//! Xue v1 quantization codebooks — the port of `xuebuild/quantize.py`.
//!
//! A codebook is built from the `quantization.<profile>` block of a
//! variable's registry entry, exactly as the metadata writes it, and hands
//! the block back verbatim for the metadata (`Codebook::metadata`), so a
//! store's `attributes.xue` is the document's block byte for byte. The port
//! of `codebook_from_metadata` in `xuebuild/quantize.py`, refusals included.
//!
//! A code is a byte unless the codebook's nodata code is above 255: a
//! series codebook (the registry's `seriesQuantization`) holds sixteen-bit
//! codes, quantized by [`LinearCodebook::quantize_wide`]. Which width a
//! block may take is for its reader to say (a profile's codebook is bytes,
//! `Registry`), so the parse here accepts any code from 0 to 65535, as
//! `codebook_from_metadata` does.
//!
//! All rounding is round-half-up: `round(x) = floor(x + 0.5)`. Every rounded
//! quantity here is non-negative, so this equals round-half-away-from-zero.
//! Round-half-even (Rust's `f64::round_ties_even`, and the IEEE 754 default)
//! must not be used; it changes codes for values landing exactly on a half
//! step.

use serde_json::{Map, Value};

use crate::encode::errors::{EncodeError, Result};

/// Linear codebook, uint8 unless its nodata code needs sixteen bits. Not
/// temperature-specific: it quantizes any linear field; the wind components
/// reuse it with a symmetric m/s range.
#[derive(Debug, Clone)]
pub struct LinearCodebook {
    pub minimum: f64,
    /// `minimum + maximum_code × step`, the top of the clamp.
    pub maximum: f64,
    pub step: f64,
    pub nodata_code: u16,
    /// The variable's id, for the error a non-finite plane raises.
    pub name: String,
}

impl LinearCodebook {
    pub fn maximum_code(&self) -> u16 {
        ((self.maximum - self.minimum) / self.step + 0.5).floor() as u16
    }

    pub fn quantize(&self, values: &[f64], codes: &mut [u8]) -> Result<()> {
        debug_assert_eq!(values.len(), codes.len());
        for (value, code) in values.iter().zip(codes.iter_mut()) {
            if !value.is_finite() {
                return Err(EncodeError::conversion(format!(
                    "{} plane contains non-finite values",
                    self.name
                )));
            }
            let clamped = value.clamp(self.minimum, self.maximum);
            *code = ((clamped - self.minimum) / self.step + 0.5).floor() as u8;
        }
        Ok(())
    }

    /// Sixteen-bit codes: the arithmetic of [`quantize`](Self::quantize),
    /// rounding and clamp included, with the wider cast the reference's
    /// `code_dtype` picks for a nodata code above 255.
    pub fn quantize_wide(&self, values: &[f64], codes: &mut [u16]) -> Result<()> {
        debug_assert_eq!(values.len(), codes.len());
        for (value, code) in values.iter().zip(codes.iter_mut()) {
            if !value.is_finite() {
                return Err(EncodeError::conversion(format!(
                    "{} plane contains non-finite values",
                    self.name
                )));
            }
            let clamped = value.clamp(self.minimum, self.maximum);
            *code = ((clamped - self.minimum) / self.step + 0.5).floor() as u16;
        }
        Ok(())
    }

    pub fn decode(&self, code: u8) -> f64 {
        self.decode_wide(u16::from(code))
    }

    pub fn decode_wide(&self, code: u16) -> f64 {
        self.minimum + f64::from(code) * self.step
    }
}

/// Logarithmic (`log1p`) codebook: sparse, long-tailed fields keep their
/// light-rain resolution. Not precipitation-specific either: it quantizes
/// any one-sided field whose interesting range spans orders of magnitude —
/// the aerosol optical depth, the particulate matter concentrations and a
/// river's discharge reuse it with their own trace, scale and maximum.
#[derive(Debug, Clone)]
pub struct PrecipitationCodebook {
    pub trace: f64,
    pub scale: f64,
    pub maximum: f64,
    pub maximum_code: u16,
    pub overflow_code: u16,
    pub nodata_code: u16,
    pub name: String,
}

impl PrecipitationCodebook {
    fn lo(&self) -> f64 {
        (self.trace / self.scale).ln_1p()
    }

    fn hi(&self) -> f64 {
        (self.maximum / self.scale).ln_1p()
    }

    fn span(&self) -> f64 {
        f64::from(self.maximum_code - 1)
    }

    pub fn quantize(&self, values: &[f64], codes: &mut [u8]) -> Result<()> {
        debug_assert_eq!(values.len(), codes.len());
        let (lo, hi, span) = (self.lo(), self.hi(), self.span());
        for (rate, code) in values.iter().zip(codes.iter_mut()) {
            if !rate.is_finite() {
                return Err(EncodeError::conversion(format!(
                    "{} plane contains non-finite values",
                    self.name
                )));
            }
            let unit = ((rate.clamp(0.0, self.maximum) / self.scale).ln_1p() - lo) / (hi - lo);
            let quantized = 1.0 + (span * unit + 0.5).floor();
            let clamped = quantized.clamp(1.0, f64::from(self.maximum_code)) as u8;
            *code = if *rate < self.trace {
                0
            } else if *rate > self.maximum {
                self.overflow_code as u8
            } else {
                clamped
            };
        }
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub enum Book {
    Linear(LinearCodebook),
    Precipitation(PrecipitationCodebook),
}

/// One profile's codebook for one variable: the arithmetic, and the block
/// it was read from.
#[derive(Debug, Clone)]
pub struct Codebook {
    pub book: Book,
    block: Map<String, Value>,
}

impl Codebook {
    /// The codebook a `quantization` block describes (the inverse of
    /// `metadata`). Refuses a block whose code range does not follow from
    /// its own parameters, since then it does not say one thing. Mirrors
    /// `codebook_from_metadata` in `xuebuild/quantize.py`, check for check.
    pub fn from_metadata(block: &Map<String, Value>, name: &str) -> Result<Codebook> {
        let number = |key: &str| -> Result<f64> {
            block
                .get(key)
                .and_then(Value::as_f64)
                .filter(|value| value.is_finite())
                .ok_or_else(|| {
                    EncodeError::conversion(format!(
                        "{name} quantization {key} must be a finite number"
                    ))
                })
        };
        let code = |key: &str| -> Result<u16> {
            block
                .get(key)
                .and_then(Value::as_u64)
                .filter(|value| *value <= u64::from(u16::MAX))
                .map(|value| value as u16)
                .ok_or_else(|| {
                    EncodeError::conversion(format!(
                        "{name} quantization {key} must be a code from 0 to 65535"
                    ))
                })
        };
        let book = match block.get("type").and_then(Value::as_str) {
            Some("linear") => {
                let step = number("scale")?;
                if step <= 0.0 || code("minimumCode")? != 0 {
                    return Err(EncodeError::conversion(format!(
                        "{name} linear quantization needs a positive scale and minimumCode 0"
                    )));
                }
                let offset = number("offset")?;
                let maximum_code = code("maximumCode")?;
                let codebook = LinearCodebook {
                    minimum: offset,
                    maximum: offset + f64::from(maximum_code) * step,
                    step,
                    nodata_code: code("nodataCode")?,
                    name: name.to_string(),
                };
                if codebook.maximum_code() != maximum_code || codebook.nodata_code <= maximum_code {
                    return Err(EncodeError::conversion(format!(
                        "{name} linear quantization code range is inconsistent"
                    )));
                }
                Book::Linear(codebook)
            }
            Some("log1p") => {
                if code("minimumCode")? != 1 || code("zeroCode")? != 0 {
                    return Err(EncodeError::conversion(format!(
                        "{name} log1p quantization needs zeroCode 0 and minimumCode 1"
                    )));
                }
                let codebook = PrecipitationCodebook {
                    trace: number("trace")?,
                    scale: number("scale")?,
                    maximum: number("maximum")?,
                    maximum_code: code("maximumCode")?,
                    overflow_code: code("overflowCode")?,
                    nodata_code: code("nodataCode")?,
                    name: name.to_string(),
                };
                if !(0.0 < codebook.trace && codebook.trace < codebook.maximum)
                    || codebook.scale <= 0.0
                    || !(1 < codebook.maximum_code
                        && codebook.maximum_code < codebook.overflow_code
                        && codebook.overflow_code < codebook.nodata_code)
                {
                    return Err(EncodeError::conversion(format!(
                        "{name} log1p quantization parameters are inconsistent"
                    )));
                }
                Book::Precipitation(codebook)
            }
            other => {
                return Err(EncodeError::conversion(format!(
                    "{name} quantization type {} is not one this encoder quantizes",
                    other.map_or_else(|| "null".to_string(), |kind| format!("{kind:?}"))
                )))
            }
        };
        Ok(Codebook {
            book,
            block: block.clone(),
        })
    }

    /// The block, as the document carries it and the metadata writes it.
    pub fn metadata(&self) -> Map<String, Value> {
        self.block.clone()
    }

    /// The code no value maps to, which pads a chunk past the grid.
    pub fn nodata_code(&self) -> u16 {
        match &self.book {
            Book::Linear(codebook) => codebook.nodata_code,
            Book::Precipitation(codebook) => codebook.nodata_code,
        }
    }

    fn name(&self) -> &str {
        match &self.book {
            Book::Linear(codebook) => &codebook.name,
            Book::Precipitation(codebook) => &codebook.name,
        }
    }

    /// Sixteen-bit codes, for a series codebook: linear only, as the
    /// registry's `seriesQuantization` is.
    pub fn quantize_wide(&self, values: &[f64], codes: &mut [u16]) -> Result<()> {
        match &self.book {
            Book::Linear(codebook) => codebook.quantize_wide(values, codes),
            Book::Precipitation(_) => Err(EncodeError::conversion(format!(
                "{}: a sixteen-bit codebook is linear",
                self.name()
            ))),
        }
    }

    /// Whether the codes need sixteen bits (`code_dtype` in the reference):
    /// every other code of a consistent block is below its nodata code.
    pub fn is_wide(&self) -> bool {
        self.nodata_code() > 0xFF
    }

    pub fn quantize(&self, values: &[f64], codes: &mut [u8]) -> Result<()> {
        if self.is_wide() {
            return Err(EncodeError::conversion(format!(
                "{}: a codebook with nodataCode {} quantizes into sixteen-bit codes, not bytes",
                self.name(),
                self.nodata_code()
            )));
        }
        match &self.book {
            Book::Linear(codebook) => codebook.quantize(values, codes),
            Book::Precipitation(codebook) => codebook.quantize(values, codes),
        }
    }

    pub fn as_linear(&self) -> Option<&LinearCodebook> {
        match &self.book {
            Book::Linear(codebook) => Some(codebook),
            Book::Precipitation(_) => None,
        }
    }

    pub fn as_precipitation(&self) -> Option<&PrecipitationCodebook> {
        match &self.book {
            Book::Linear(_) => None,
            Book::Precipitation(codebook) => Some(codebook),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Codebook;
    use crate::encode::registry::Registry;
    use serde_json::{json, Map, Value};

    fn block(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn linear_codebook_rounds_half_up() {
        let book = Registry::embedded().codebook("quality", "tmp2m").unwrap();
        // -60 + 0.5 * 1 = -59.5 is exactly on a step; -59.75 sits exactly
        // half way and must round up, which round-half-even would not do.
        let values = [-60.0, -59.75, -59.5, 0.0, 50.0, 99.0, -99.0];
        let mut codes = [0u8; 7];
        book.quantize(&values, &mut codes).unwrap();
        assert_eq!(codes, [0, 1, 1, 120, 220, 220, 0]);
        assert_eq!(book.as_linear().unwrap().maximum, 50.0);
        assert_eq!(book.as_linear().unwrap().decode(120), 0.0);
        assert!(book
            .quantize(&[f64::NAN], &mut [0])
            .unwrap_err()
            .to_string()
            .contains("tmp2m"));
    }

    #[test]
    fn precipitation_codebook_marks_dry_and_overflow() {
        let book = Registry::embedded().codebook("quality", "prate").unwrap();
        let values = [0.0, 0.009, 0.01, 1.0, 128.0, 200.0];
        let mut codes = [0u8; 6];
        book.quantize(&values, &mut codes).unwrap();
        assert_eq!(codes[0], 0, "dry");
        assert_eq!(codes[1], 0, "below trace is dry");
        assert_eq!(codes[2], 1, "trace is the first positive code");
        assert_eq!(codes[4], 253, "the maximum decodes to exactly the maximum");
        assert_eq!(codes[5], 254, "above the maximum is the overflow code");
        assert!(codes[3] > 1 && codes[3] < 253);
        assert_eq!(book.as_precipitation().unwrap().overflow_code, 254);
    }

    /// The block comes back as it went in, and a block that does not say
    /// one thing is refused the way the reference refuses it.
    #[test]
    fn a_codebook_is_its_block_and_nothing_else() {
        let linear = block(
            json!({"type": "linear", "offset": 0.0, "scale": 0.02, "minimumCode": 0, "maximumCode": 126, "nodataCode": 255}),
        );
        let book = Codebook::from_metadata(&linear, "clw").unwrap();
        assert_eq!(book.metadata(), linear);
        let mut wrong = linear.clone();
        wrong.insert("nodataCode".into(), json!(100));
        assert!(Codebook::from_metadata(&wrong, "clw").is_err());
        let mut wrong = linear.clone();
        wrong.insert("minimumCode".into(), json!(1));
        assert!(Codebook::from_metadata(&wrong, "clw").is_err());
        let mut wrong = linear.clone();
        wrong.insert("scale".into(), json!("0.02"));
        assert!(Codebook::from_metadata(&wrong, "clw")
            .unwrap_err()
            .to_string()
            .contains("scale"));

        let log = block(
            json!({"type": "log1p", "trace": 0.01, "scale": 0.05, "maximum": 128.0, "minimumCode": 1, "maximumCode": 253, "zeroCode": 0, "overflowCode": 254, "nodataCode": 255}),
        );
        assert_eq!(
            Codebook::from_metadata(&log, "prate").unwrap().metadata(),
            log
        );
        let mut wrong = log.clone();
        wrong.insert("overflowCode".into(), json!(253));
        assert!(Codebook::from_metadata(&wrong, "prate").is_err());
        let mut wrong = log.clone();
        wrong.insert("zeroCode".into(), json!(1));
        assert!(Codebook::from_metadata(&wrong, "prate").is_err());
        let mut wrong = log.clone();
        wrong.insert("type".into(), json!("cubic"));
        assert!(Codebook::from_metadata(&wrong, "prate")
            .unwrap_err()
            .to_string()
            .contains("cubic"));
        let mut wrong = linear.clone();
        wrong.insert("nodataCode".into(), json!(65536));
        assert!(Codebook::from_metadata(&wrong, "clw")
            .unwrap_err()
            .to_string()
            .contains("65535"));
    }

    /// A series codebook (`SERIES_CODEBOOK_TABLE` in the reference): codes
    /// to 65535, the same round-half-up and clamp as a byte codebook, and
    /// never quantized into bytes.
    #[test]
    fn a_sixteen_bit_codebook_rounds_half_up_and_clamps() {
        let wide = block(
            json!({"type": "linear", "offset": -90.0, "scale": 0.1, "minimumCode": 0, "maximumCode": 1500, "nodataCode": 65535}),
        );
        let book = Codebook::from_metadata(&wide, "tmp2m").unwrap();
        assert!(book.is_wide());
        assert_eq!(book.nodata_code(), 65535);
        assert_eq!(book.metadata(), wide);
        let linear = book.as_linear().unwrap();
        // The clamp's top is the reference's given maximum, 60.0, exactly.
        assert_eq!(linear.maximum, 60.0);
        let values = [-120.0, -90.0, -89.95, 0.0, 21.37, 60.0, 75.0];
        let mut codes = [0u16; 7];
        book.quantize_wide(&values, &mut codes).unwrap();
        let expected: Vec<u16> = values
            .iter()
            .map(|value: &f64| ((value.clamp(-90.0, 60.0) + 90.0) / 0.1 + 0.5).floor() as u16)
            .collect();
        assert_eq!(codes.to_vec(), expected);
        assert_eq!(
            (codes[0], codes[1], codes[3], codes[5], codes[6]),
            (0, 0, 900, 1500, 1500)
        );
        assert!(book.quantize_wide(&[f64::INFINITY], &mut [0]).is_err());
        assert!(
            book.quantize(&[0.0], &mut [0u8]).is_err(),
            "sixteen-bit codes never fit a byte"
        );

        let prate = block(
            json!({"type": "linear", "offset": 0.0, "scale": 0.01, "minimumCode": 0, "maximumCode": 65500, "nodataCode": 65535}),
        );
        let book = Codebook::from_metadata(&prate, "prate").unwrap();
        assert_eq!(book.as_linear().unwrap().maximum, 655.0);
        let mut codes = [0u16; 3];
        book.quantize_wide(&[0.004, 0.006, 1000.0], &mut codes)
            .unwrap();
        assert_eq!(codes, [0, 1, 65500]);

        let narrow = Registry::embedded().codebook("quality", "prate").unwrap();
        assert!(!narrow.is_wide());
        assert!(
            narrow.quantize_wide(&[1.0], &mut [0]).is_err(),
            "a series codebook is linear"
        );
    }
}
