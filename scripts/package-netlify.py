#!/usr/bin/env python3
"""Prepara dist/ y un ZIP para el despliegue estático en Netlify."""
import json
import shutil
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
ARCHIVE = ROOT / "teaching-guide-ml-netlify.zip"


def main():
    required = ["html/index.html", "css/style.css", "javascript/app.js",
                "assets/images/header-bg.webp", "config/guide.pdf", "config/hotspots.json"]
    config = json.loads((ROOT / "config/hotspots.json").read_text())
    for page in config["pages"]:
        for hotspot in page["hotspots"]:
            required.append(urlsplit(urljoin("https://site.invalid/", hotspot["audio"])).path.lstrip("/"))
    missing = [name for name in required if not (ROOT / name).is_file()]
    if missing:
        raise SystemExit("Faltan recursos: " + ", ".join(sorted(set(missing))))
    if DIST.is_symlink():
        raise SystemExit("dist/ no puede ser un enlace simbólico.")
    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir()
    for directory in ("html", "css", "javascript", "assets"):
        shutil.copytree(ROOT / directory, DIST / directory)
    shutil.copytree(ROOT / "config", DIST / "config",
                    ignore=shutil.ignore_patterns("guide.pdf", "guide-web.pdf", "guide-web.tmp.pdf"))
    web_pdf = ROOT / "config/guide-web.pdf"
    selected_pdf = web_pdf if web_pdf.is_file() else ROOT / "config/guide.pdf"
    shutil.copy2(selected_pdf, DIST / "config/guide.pdf")
    print(f"PDF incluido: {selected_pdf.name}", flush=True)
    # La portada debe estar en la raíz. Las rutas CSS conservan su base original.
    index = (ROOT / "html/index.html").read_text()
    index = index.replace('../css/', './css/').replace('../javascript/', './javascript/')
    (DIST / "index.html").write_text(index)
    with ZipFile(ARCHIVE, "w", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for file in sorted(DIST.rglob("*")):
            if file.is_file():
                archive.write(file, file.relative_to(DIST))
    with ZipFile(ARCHIVE) as archive:
        if archive.testzip() is not None:
            raise SystemExit("El ZIP no superó la verificación de integridad.")
        assert "index.html" in archive.namelist()
        assert "config/guide.pdf" in archive.namelist()
    print(f"Carpeta lista: {DIST}")
    print(f"ZIP verificado: {ARCHIVE} ({ARCHIVE.stat().st_size / 1024**2:.1f} MiB)")
    print(f"Recursos referenciados comprobados: {len(set(required))}")


if __name__ == "__main__":
    main()
