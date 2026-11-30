#!/usr/bin/env python3
"""Crea un PDF visual para pantalla, sin modificar el original.
Requiere: pip install pymupdf
La copia web convierte cada página a imagen: no conserva texto seleccionable.
"""
from pathlib import Path
import pymupdf

root = Path(__file__).resolve().parents[1]
source = root / 'config/guide.pdf'
target = root / 'config/guide-web.pdf'
temporary = root / 'config/guide-web.tmp.pdf'
with pymupdf.open(source) as original, pymupdf.open() as optimized:
    print(f'Preparando {len(original)} páginas para pantalla...', flush=True)
    for number, page in enumerate(original):
        pixmap = page.get_pixmap(dpi=120, colorspace=pymupdf.csRGB, alpha=False)
        image = pixmap.tobytes('jpeg', jpg_quality=78)
        output_page = optimized.new_page(width=page.rect.width, height=page.rect.height)
        output_page.insert_image(output_page.rect, stream=image)
        if (number + 1) % 10 == 0:
            print(f'{number + 1}/{len(original)} páginas', flush=True)
    optimized.save(temporary, garbage=4, deflate=True, use_objstms=1)
with pymupdf.open(source) as original, pymupdf.open(temporary) as optimized:
    assert len(original) == len(optimized)
    for before, after in zip(original, optimized):
        assert before.rect == after.rect, 'Cambió el tamaño de una página'
        assert len(after.get_images()) == 1, 'Página sin imagen'
    for number in (0, 2, 23, 51, len(optimized) - 1):
        pixmap = optimized[number].get_pixmap()
        assert pixmap.width > 0 and pixmap.height > 0
# Publicar la copia solo después de finalizar y verificarla.
temporary.replace(target)
print(f'PDF web: {target.stat().st_size / 1024**2:.1f} MiB', flush=True)
print('Verificados: número, dimensiones e imagen de todas las páginas; renderizado de 5 páginas.')
