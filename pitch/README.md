# Pitch

- [`allowance-pitch.pdf`](allowance-pitch.pdf): the pitch, 12 slides.
- [`pitch.html`](pitch.html): its source, one `<section>` per slide (1280 × 720).
  Open it in a browser to read it; `pitch.html#s3` shows the third slide alone.

To rebuild the PDF after editing, print the page with any Chromium-based
browser:

```bash
chromium --headless --no-pdf-header-footer --print-to-pdf=pitch/allowance-pitch.pdf pitch/pitch.html
```

The screenshots in `img/` are of the web app on preprod.
