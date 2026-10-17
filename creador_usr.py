#!/usr/bin/env python3
"""
Registro individual parametrizado.
Uso: python3 simular_individual.py "<pnom>" "<pape>" "<sape>" "<correo>" [org]
Datos de contacto/fiscal fijos (Venezuela) y contraseña por defecto.
"""
import sys
from playwright.sync_api import sync_playwright

PNOM, PAPE, SAPE, EMAIL = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
ORG = sys.argv[5] if len(sys.argv) > 5 else "EMPRESA"
SHOTS = "/home/user/shots_" + EMAIL.split("@")[0]

def log(m): print(m, flush=True)

def aceptar_cookies(page):
    try:
        if page.is_visible("#el-ck-banner"):
            page.click("#ck1-ok"); page.wait_for_timeout(600)
    except Exception: pass
    try:
        if page.is_visible("#gateCk"):
            page.click("#gateACEPTAR"); page.wait_for_load_state("load"); page.wait_for_timeout(1500)
    except Exception: pass

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    ctx = browser.new_context(
        **{"user_agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
           "viewport": {"width": 390, "height": 844}, "device_scale_factor": 3, "is_mobile": True, "has_touch": True},
        locale="es-VE", timezone_id="America/Caracas",
    )
    page = ctx.new_page()
    try:
        log(f"== Validación de equipo (org={ORG}) ==")
        page.goto(f"https://app.empowerlinkbpo.com/validacion.html?org={ORG}", wait_until="load", timeout=60000)
        page.wait_for_timeout(1200)
        aceptar_cookies(page)
        page.click("#optIphone")
        page.wait_for_selector("#screenConfirm:not([hidden])", timeout=10000)
        page.click("#btnSi")
        page.wait_for_selector("#verdictOk:not([hidden])", timeout=10000)
        page.wait_for_timeout(400)
        log(f"  Veredicto: {page.inner_text('#verdictOk h2')}")
        page.screenshot(path=f"{SHOTS}/01_aplicas.png")

        log("== Crear mi cuenta -> /registro ==")
        with page.expect_navigation(timeout=30000):
            page.click("#continuar")
        page.wait_for_load_state("load")
        page.wait_for_timeout(1800)
        aceptar_cookies(page)
        page.wait_for_selector("#pnom", state="visible", timeout=20000)
        if page.evaluate("document.getElementById('email').readOnly"):
            page.evaluate("document.getElementById('email').readOnly = false")

        log("== Paso 1: datos de cuenta ==")
        page.fill("#pnom", PNOM)
        page.fill("#pape", PAPE)
        if SAPE: page.fill("#sape", SAPE)
        page.fill("#email", EMAIL)
        page.fill("#password", "ByP2026$")
        page.select_option("#nacDia", "1")
        page.select_option("#nacMes", "1")
        page.select_option("#nacAnio", "2000")
        page.wait_for_timeout(250)
        nombre_comp = page.evaluate("([document.getElementById('pnom').value, document.getElementById('snom').value, document.getElementById('pape').value, document.getElementById('sape').value].filter(Boolean).join(' '))")
        log(f"  Nombre completo: {nombre_comp}")
        log(f"  Email: {page.input_value('#email')} | Fecha: 1/1/2000")
        page.screenshot(path=f"{SHOTS}/02_formulario_cuenta.png")

        page.click("#next1")
        page.wait_for_selector('[data-paso="2"]:not([hidden])', timeout=10000)
        page.wait_for_timeout(400)

        log("== Paso 2: contacto y envío (Venezuela) ==")
        page.select_option("#pais", "VE")
        page.dispatch_event("#pais", "change")
        page.wait_for_timeout(400)
        page.fill("#telefono", "4128913842")
        page.fill("#cedula", "19276400")
        page.select_option("#departamento", label="Aragua")
        page.wait_for_timeout(300)
        if page.is_visible("#ciudadSel"):
            page.select_option("#ciudadSel", label="Sucre")
        else:
            page.fill("#ciudad", "Sucre")
        page.fill("#parroquia", "Simon Bolivar")
        page.fill("#direccion", "Corinsa")
        page.select_option("#entorno", "comercial")
        page.check("#compromiso50")
        page.check("#aceptaPolitica")
        page.wait_for_timeout(250)
        log(f"  Estado: {page.input_value('#departamento')} | Municipio: {page.input_value('#ciudad') or page.input_value('#ciudadSel')} | Parroquia: {page.input_value('#parroquia')}")
        page.screenshot(path=f"{SHOTS}/03_contacto_envio.png")

        log("== Crear cuenta ==")
        page.click("#btn")
        try:
            page.wait_for_selector("#msg.show", timeout=120000)
        except Exception:
            pass
        page.wait_for_timeout(800)
        msg_class = page.get_attribute("#msg", "class") or ""
        msg_text = page.inner_text("#msg").strip()
        page.screenshot(path=f"{SHOTS}/04_resultado.png")
        tipo = "OK" if "ok" in msg_class else ("ERROR" if "err" in msg_class else msg_class)
        log(f"  Mensaje ({tipo}): {msg_text}")
    except Exception as e:
        log(f"  EXCEPCION: {str(e)[:300]}")
        page.screenshot(path=f"{SHOTS}/error.png")
    finally:
        ctx.close()
        browser.close()