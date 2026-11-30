//! The series stores' sixteen-bit codes on disk while a build runs — the
//! port of `_SeriesSpool` in `xuebuild/binconvert.py`.
//!
//! One file per widened variable (`docs/zarr-profile.md`, "Series store"),
//! frame-major and little-endian, the plane of the run axis's `i`-th frame
//! at `i × plane length × 2` bytes. The quantization workers write a plane
//! as each file finishes, by positioned writes on one handle, so they never
//! wait on each other's offsets; a series store reads its variable back a
//! block row at a time ([`WideCodes`]), so the run's sixteen-bit codes are
//! never all held in memory beside its byte codes. The spool owns its
//! scratch directory, unique to the build (process id and a sequence
//! number), and removes it when dropped: on success, on an error returned
//! anywhere in the build, and on an unwinding panic.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use crate::encode::errors::{EncodeError, Result};
use crate::encode::quantize::Codebook;
use crate::encode::zarrstore::WideCodes;

/// The prefix of a spool's scratch directory, as the reference names its own.
const PREFIX: &str = "xue-series-";

struct SpoolVariable {
    id: String,
    codebook: Codebook,
    plane_length: usize,
    path: PathBuf,
    /// `None` once released: its series store is written.
    file: Mutex<Option<File>>,
    /// Which rows of the axis a plane was written to.
    written: Mutex<Vec<bool>>,
}

pub struct SeriesSpool {
    directory: PathBuf,
    unit_seconds: i64,
    rows: BTreeMap<i64, usize>,
    variables: Vec<SpoolVariable>,
}

fn spool_error(path: &Path, error: &std::io::Error) -> EncodeError {
    EncodeError::conversion(format!("series spool {}: {error}", path.display()))
}

#[cfg(unix)]
fn write_at(file: &File, bytes: &[u8], offset: u64) -> std::io::Result<()> {
    std::os::unix::fs::FileExt::write_all_at(file, bytes, offset)
}

#[cfg(unix)]
fn read_at(file: &File, bytes: &mut [u8], offset: u64) -> std::io::Result<()> {
    std::os::unix::fs::FileExt::read_exact_at(file, bytes, offset)
}

#[cfg(windows)]
fn write_at(file: &File, mut bytes: &[u8], mut offset: u64) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !bytes.is_empty() {
        let written = file.seek_write(bytes, offset)?;
        if written == 0 {
            return Err(std::io::ErrorKind::WriteZero.into());
        }
        bytes = &bytes[written..];
        offset += written as u64;
    }
    Ok(())
}

#[cfg(windows)]
fn read_at(file: &File, mut bytes: &mut [u8], mut offset: u64) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !bytes.is_empty() {
        let read = file.seek_read(bytes, offset)?;
        if read == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        bytes = &mut bytes[read..];
        offset += read as u64;
    }
    Ok(())
}

impl SeriesSpool {
    /// A spool in a scratch directory under `parent` for `variables`
    /// (`(id, series codebook, plane length)`) over the run axis `offsets`;
    /// `None` when no variable is widened, so nothing is created.
    pub fn create(
        parent: &Path,
        variables: Vec<(String, Codebook, usize)>,
        offsets: &[i64],
        unit_seconds: i64,
    ) -> Result<Option<SeriesSpool>> {
        if variables.is_empty() {
            return Ok(None);
        }
        static SEQUENCE: AtomicU64 = AtomicU64::new(0);
        fs::create_dir_all(parent).map_err(|error| spool_error(parent, &error))?;
        let directory = loop {
            let candidate = parent.join(format!(
                "{PREFIX}{}-{}",
                std::process::id(),
                SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
            match fs::create_dir(&candidate) {
                Ok(()) => break candidate,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(spool_error(&candidate, &error)),
            }
        };
        // Owned from here on: a failure below still removes the directory.
        let mut spool = SeriesSpool {
            directory,
            unit_seconds,
            rows: offsets
                .iter()
                .enumerate()
                .map(|(row, offset)| (*offset, row))
                .collect(),
            variables: Vec::with_capacity(variables.len()),
        };
        for (id, codebook, plane_length) in variables {
            let path = spool.directory.join(format!("{id}.u16"));
            let file = fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(|error| spool_error(&path, &error))?;
            file.set_len((offsets.len() * plane_length * 2) as u64)
                .map_err(|error| spool_error(&path, &error))?;
            spool.variables.push(SpoolVariable {
                id,
                codebook,
                plane_length,
                path,
                file: Mutex::new(Some(file)),
                written: Mutex::new(vec![false; offsets.len()]),
            });
        }
        Ok(Some(spool))
    }

    fn variable(&self, variable_id: &str) -> Option<&SpoolVariable> {
        self.variables
            .iter()
            .find(|variable| variable.id == variable_id)
    }

    pub fn contains(&self, variable_id: &str) -> bool {
        self.variable(variable_id).is_some()
    }

    /// The series codebook a spooled variable is quantized under.
    pub fn codebook(&self, variable_id: &str) -> Option<&Codebook> {
        self.variable(variable_id)
            .map(|variable| &variable.codebook)
    }

    /// Quantize one plane of a spooled variable under its series codebook,
    /// from the float plane its byte codes were quantized from, and write
    /// it at its frame's row. A frame off the run's axis is published by
    /// nothing and is left out.
    pub fn quantize_and_write(
        &self,
        variable_id: &str,
        lead_seconds: i64,
        values: &[f64],
    ) -> Result<()> {
        let variable = self
            .variable(variable_id)
            .ok_or_else(|| EncodeError::bundle(format!("{variable_id} is not spooled")))?;
        let Some(&row) = self.rows.get(&(lead_seconds / self.unit_seconds)) else {
            return Ok(());
        };
        if values.len() != variable.plane_length {
            return Err(EncodeError::conversion(format!(
                "{variable_id}: a plane of {} values where the spool holds {}",
                values.len(),
                variable.plane_length
            )));
        }
        let mut codes = vec![0u16; values.len()];
        variable.codebook.quantize_wide(values, &mut codes)?;
        let mut bytes = Vec::with_capacity(codes.len() * 2);
        for code in &codes {
            bytes.extend_from_slice(&code.to_le_bytes());
        }
        drop(codes);
        {
            let file = variable.file.lock().expect("spool file");
            let file = file.as_ref().ok_or_else(|| {
                EncodeError::bundle(format!("{variable_id} was released before it was written"))
            })?;
            write_at(file, &bytes, (row * variable.plane_length * 2) as u64)
                .map_err(|error| spool_error(&variable.path, &error))?;
        }
        variable.written.lock().expect("spool rows")[row] = true;
        Ok(())
    }

    /// The variable's planes on `offsets`, as the series writer reads them.
    pub fn planes(&self, variable_id: &str, offsets: &[i64]) -> Result<SpooledPlanes> {
        let variable = self
            .variable(variable_id)
            .ok_or_else(|| EncodeError::bundle(format!("{variable_id} is not spooled")))?;
        let rows = offsets
            .iter()
            .map(|offset| {
                self.rows.get(offset).copied().ok_or_else(|| {
                    EncodeError::bundle(format!(
                        "{variable_id}: offset {offset} is off the run's axis"
                    ))
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let written = variable.written.lock().expect("spool rows");
        let missing: Vec<i64> = offsets
            .iter()
            .zip(&rows)
            .filter(|(_, row)| !written[**row])
            .map(|(offset, _)| *offset)
            .collect();
        if !missing.is_empty() {
            return Err(EncodeError::bundle(format!(
                "{variable_id}: no series codes were spooled for offsets {missing:?}"
            )));
        }
        let file = variable.file.lock().expect("spool file");
        let file = file
            .as_ref()
            .ok_or_else(|| {
                EncodeError::bundle(format!("{variable_id} is not spooled, or was released"))
            })?
            .try_clone()
            .map_err(|error| spool_error(&variable.path, &error))?;
        Ok(SpooledPlanes {
            file,
            path: variable.path.clone(),
            rows,
            plane_length: variable.plane_length,
        })
    }

    /// Drop one variable's spool once its series store is written; a
    /// variable never spooled is let be.
    pub fn release(&self, variable_id: &str) {
        if let Some(variable) = self.variable(variable_id) {
            if variable.file.lock().expect("spool file").take().is_some() {
                let _ = fs::remove_file(&variable.path);
            }
        }
    }
}

impl Drop for SeriesSpool {
    fn drop(&mut self) {
        for variable in &self.variables {
            variable.file.lock().map(|mut file| file.take()).ok();
        }
        let _ = fs::remove_dir_all(&self.directory);
    }
}

/// One spooled variable's planes on a store's axis, read back by position.
pub struct SpooledPlanes {
    file: File,
    path: PathBuf,
    rows: Vec<usize>,
    plane_length: usize,
}

impl WideCodes for SpooledPlanes {
    fn frame_count(&self) -> usize {
        self.rows.len()
    }

    fn plane_length(&self, _frame: usize) -> usize {
        self.plane_length
    }

    fn read_cells(&self, frame: usize, start: usize, out: &mut [u16]) -> Result<()> {
        if start + out.len() > self.plane_length {
            return Err(EncodeError::bundle("a band of rows runs past its plane"));
        }
        let mut bytes = vec![0u8; out.len() * 2];
        let offset = ((self.rows[frame] * self.plane_length + start) * 2) as u64;
        read_at(&self.file, &mut bytes, offset).map_err(|error| spool_error(&self.path, &error))?;
        for (code, pair) in out.iter_mut().zip(bytes.chunks_exact(2)) {
            *code = u16::from_le_bytes([pair[0], pair[1]]);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::SeriesSpool;
    use crate::encode::quantize::Codebook;
    use crate::encode::zarrstore::WideCodes;
    use serde_json::json;

    fn tmp2m() -> Codebook {
        let block = json!({"type": "linear", "offset": -90.0, "scale": 0.1, "minimumCode": 0, "maximumCode": 1500, "nodataCode": 65535});
        Codebook::from_metadata(block.as_object().unwrap(), "tmp2m series").unwrap()
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let root =
            std::env::temp_dir().join(format!("xue-spool-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        root
    }

    #[test]
    fn nothing_widened_creates_nothing() {
        let root = scratch("empty");
        assert!(SeriesSpool::create(&root, Vec::new(), &[0, 1], 3600)
            .unwrap()
            .is_none());
        assert!(!root.exists());
    }

    #[test]
    fn planes_go_in_by_frame_and_come_back_a_band_at_a_time() {
        let root = scratch("planes");
        let offsets = [0, 3, 6];
        let spool = SeriesSpool::create(&root, vec![("tmp2m".into(), tmp2m(), 6)], &offsets, 3600)
            .unwrap()
            .expect("a spool");
        let directory = std::fs::read_dir(&root)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert!(directory
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("xue-series-"));
        // Written out of order, the way the workers finish; a frame off the
        // axis is left out.
        for (lead_hours, base) in [(6i64, 20.0), (0, -90.0), (3, 0.0), (9, 50.0)] {
            let values: Vec<f64> = (0..6).map(|cell| base + f64::from(cell) * 0.1).collect();
            spool
                .quantize_and_write("tmp2m", lead_hours * 3600, &values)
                .unwrap();
        }
        assert!(
            spool.planes("tmp2m", &[0, 3, 6, 9]).is_err(),
            "9 is off the axis"
        );
        let planes = spool.planes("tmp2m", &[3, 6]).unwrap();
        assert_eq!(planes.frame_count(), 2);
        let mut band = [0u16; 3];
        planes.read_cells(0, 3, &mut band).unwrap();
        assert_eq!(band, [903, 904, 905]);
        planes.read_cells(1, 0, &mut band).unwrap();
        assert_eq!(band, [1100, 1101, 1102]);
        assert!(planes.read_cells(1, 4, &mut band).is_err());
        drop(planes);
        assert!(spool.planes("ugrd10m", &[0]).is_err());

        spool.release("tmp2m");
        assert!(spool.planes("tmp2m", &[0]).is_err(), "released");
        assert!(
            std::fs::read_dir(&directory).unwrap().next().is_none(),
            "the file goes with its release"
        );
        drop(spool);
        assert!(!directory.exists(), "the directory goes with the spool");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_unwritten_frame_is_refused() {
        let root = scratch("unwritten");
        let spool = SeriesSpool::create(&root, vec![("tmp2m".into(), tmp2m(), 2)], &[0, 1], 3600)
            .unwrap()
            .unwrap();
        spool.quantize_and_write("tmp2m", 0, &[0.0, 1.0]).unwrap();
        assert!(spool.planes("tmp2m", &[0]).is_ok());
        let message = spool.planes("tmp2m", &[0, 1]).err().unwrap().to_string();
        assert!(
            message.contains("no series codes were spooled"),
            "{message}"
        );
        assert!(
            spool.quantize_and_write("tmp2m", 3600, &[0.0]).is_err(),
            "a plane of the wrong length"
        );
        drop(spool);
        let _ = std::fs::remove_dir_all(&root);
    }
}
