{{- /*
  The theme's per-page Markdown output (layouts/all.md in OINK), with the
  documents' links resolved. The Markdown output carries the source text, to
  which no render hook applies, so a link written for GitHub (`stac.md`)
  would resolve against the page's URL and miss. Each inline link of a page
  built from docs/ goes through the same resolver as the HTML render hook.
*/ -}}
{{- .Page.Store.Set "tdOutputFormat" "markdown" -}}
{{- $md := "" -}}
{{- if and .FirstSection (.FirstSection.OutputFormats.Get "LLMSFULL") -}}
  {{- $md = partialCached "content/markdown-document.md" . .Site.BaseURL .Site.Language.Lang .Site.Version.Name .Site.Role.Name .Path -}}
{{- else -}}
  {{- $md = partial "content/markdown-document.md" . -}}
{{- end -}}
{{- with .Params.xue_source -}}
  {{- $source := . -}}
  {{- range findRESubmatch `\]\(([^()\s]+)\)` $md -}}
    {{- $dest := partial "xue/link-dest.html" (dict "source" $source "dest" (index . 1) "markdown" true) -}}
    {{- if ne $dest (index . 1) -}}
      {{- $md = replace $md (index . 0) (printf "](%s)" $dest) -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- $md -}}
