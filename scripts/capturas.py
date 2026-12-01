"""Capturas reales de la demo con Playwright (Chromium headless).

Uso: con el servidor de demo arrancado (npm run demo), en otra terminal:
    pip install playwright && playwright install chromium
    python3 scripts/capturas.py [http://127.0.0.1:8790]
Deja los PNG en docs/screenshots/.
"""
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8790"
SALIDA = Path(__file__).resolve().parent.parent / "docs" / "screenshots"
SALIDA.mkdir(parents=True, exist_ok=True)


def espera_respuesta(page):
    page.wait_for_function("!document.querySelector('.escribiendo')", timeout=30_000)
    page.wait_for_timeout(300)


def pregunta(page, texto):
    page.fill("#mensaje", texto)
    page.click("#enviar")
    page.wait_for_selector(".msg.assistant")
    espera_respuesta(page)


with sync_playwright() as p:
    nav = p.chromium.launch()
    page = nav.new_page(viewport={"width": 1440, "height": 900}, device_scale_factor=1)

    # 1. administración: captación y filtro inteligente
    page.goto(f"{URL}/?usuario=u-admin-marta")
    page.wait_for_selector("#filas tr")
    page.fill("#textoFiltro", "lo que ha entrado este mes con un 30% de descuento")
    page.click("#formFiltro button[type=submit]")
    page.wait_for_function("document.querySelector('#explicacion').textContent.includes('activos.')")
    pregunta(page, "¿Cómo va la captación de clientes?")
    pregunta(page, "Viviendas en Valencia por menos de 150.000")
    page.screenshot(path=str(SALIDA / "01-admin-filtro-y-chat.png"))

    # 2. ficha abierta + recomendación + tareas
    page.click("#nueva")
    page.click("#filas tr[data-id] >> nth=0")
    pregunta(page, "¿Qué hago con este activo?")
    boton = page.locator("button:has-text('Sí, prepáralo')")
    if boton.count():
        boton.first.click()
        page.wait_for_timeout(300)
        espera_respuesta(page)
    page.screenshot(path=str(SALIDA / "02-ficha-recomendacion-tareas.png"))

    # 3. gestor: propietario oculto y borrador de correo sin destinatario
    page.goto(f"{URL}/?usuario=u-gestor-jorge")
    page.wait_for_selector("#filas tr[data-id]")
    page.click("#filas tr[data-id] >> nth=1")
    pregunta(page, "¿De quién es este activo?")
    ref = page.locator("#contextoTitulo").inner_text().split(" ")[0]
    pregunta(page, f"Escribe un correo al propietario del {ref} para preguntar si sigue disponible")
    page.screenshot(path=str(SALIDA / "03-gestor-propietario-oculto.png"))

    # 4. gestor: contabilidad denegada, documentación (RAG) y Excel
    page.click("#nueva")
    pregunta(page, "Resumen de la contabilidad")
    pregunta(page, "¿Qué es un NPL?")
    pregunta(page, "Pásame en Excel los locales de Barcelona")
    page.screenshot(path=str(SALIDA / "04-gestor-permisos-rag-excel.png"))

    # 5. correo a un cliente con confirmación
    page.goto(f"{URL}/?usuario=u-admin-marta")
    page.wait_for_selector("#filas tr[data-id]")
    page.click("#filas tr[data-id] >> nth=2")
    ref = page.locator("#contextoTitulo").inner_text().split(" ")[0]
    pregunta(page, f"Escribe un correo a Carmen sobre el {ref}")
    page.locator("button:has-text('Vale, mándalo')").first.click()
    page.wait_for_selector(".hecho")
    page.screenshot(path=str(SALIDA / "05-borrador-correo-confirmado.png"))

    nav.close()
print("capturas en", SALIDA)
