#!/usr/bin/env python3
"""
Simula navegación desde un iPhone 12 y completa el flujo de registro de EmpowerLink
para varios asesores consecutivos: validación de equipo -> crear cuenta (2 pasos).

Uso: python3 simular_lote.py [ORG] [num1 num2 ...]
Por defecto: ORG=EMPRESA, nums = 4..10  ->  asesor00N@bypsolutionsbpo.com / comercial 00N
"""
import json
import sys
import time
from playwright.sync_api import sync_playwright

ORG = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].isdigit() else "EMPRESA"
NUMS = [int(a) for a in sys.argv if a.isdigit()] or list(range(4, 11))
PAUSA_ENTRE_REGISTROS = 8  # segundos

def log(msg):
    print(msg, flush=True)

def aceptar_cookies(page):
    """Cierra el banner de cookies (analytics.js) y el gate de consentimiento si aparecen."""
    try:
        if page.is_visible("#el-ck-banner"):
            page.click("#ck1-ok")
            page.wait_for_timeout(600)
    except Exception:
        pass
    try:
        if page.is_visible("#gateCk"):
            page.click("#gateAceptar")
            page.wait_for_load_state("load")
            page.wait_for_timeout(1500)
    except Exception:
        pass

def registrar_asesor(browser, num):
    correo = f"asesor{num:03d}@bypsolutionsbpo.com"
    apellido = f"comercial {num:03d}"
    shots = f"/home/user/shots_{num:03d}"
    res = {"num": num, "correo": correo, "apellido": apellido, "org": ORG,
           "estado": "sin iniciar", "mensaje": ""}
    log(f"\n===== ASESOR {num:03d} · {correo} · org={ORG} =====")

    ctx = browser.new_context(
        **{"user_agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
           "viewport": {"width": 390, "height": 844}, "device_scale_factor": 3, "is_mobile": True, "has_touch": True},
        locale="es-VE", timezone_id="America/Caracas",
    )
    page = ctx.new_page()
    try:
        page.goto(f"https://app.empowerlinkbpo.com/validacion.html?org={ORG}", wait_until="load", timeout=60000)
        page.wait_for_timeout(1200)
        aceptar_cookies(page)

        # 1. iPhone -> 2. Sí lo es -> verdicto
        page.click("#optIphone")
        page.wait_for_selector("#screenConfirm:not([hidden])", timeout=10000)
        page.screenshot(path=f"{shots}/01_equipo.png")
        page.click("#btnSi")
        page.wait_for_selector("#verdictOk:not([hidden])", timeout=10000)
        page.wait_for_timeout(400)
        page.screenshot(path=f"{shots}/02_aplicas.png")

        # 3. Crear mi cuenta -> /registro
        with page.expect_navigation(timeout=30000):
            page.click("#continuar")
        page.wait_for_load_state("load")
        page.wait_for_timeout(1800)
        aceptar_cookies(page)
        page.wait_for_selector("#pnom", state="visible", timeout=20000)
        if page.evaluate("document.getElementById('email').readOnly"):
            page.evaluate("document.getElementById('email').readOnly = false")

        # 4-9. Paso 1
        page.fill("#pnom", "Asesor")
        page.fill("#pape", apellido)
        page.fill("#email", correo)
        page.fill("#password", "ByP2026$")
        page.select_option("#nacDia", "1")
        page.select_option("#nacMes", "1")
        page.select_option("#nacAnio", "2000")
        page.wait_for_timeout(250)
        page.screenshot(path=f"{shots}/03_formulario_cuenta.png")
        res["apellido_ok"] = page.input_value("#pape")
        res["correo_ok"] = page.input_value("#email")

        # Continuar -> paso 2
        page.click("#next1")
        page.wait_for_selector('[data-paso="2"]:not([hidden])', timeout=10000)
        page.wait_for_timeout(400)

        # 10-18. Paso 2 (Venezuela)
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
        page.screenshot(path=f"{shots}/04_contacto_envio.png")

        # 19. Crear cuenta
        page.click("#btn")
        try:
            page.wait_for_selector("#msg.show", timeout=120000)
        except Exception:
            pass
        page.wait_for_timeout(800)
        msg_class = page.get_attribute("#msg", "class") or ""
        msg_text = page.inner_text("#msg").strip()
        page.screenshot(path=f"{shots}/05_resultado.png")

        res["mensaje"] = msg_text
        if "ok" in msg_class:
            res["estado"] = "creada"
        elif "err" in msg_class:
            res["estado"] = "ya_existia" if "ya tiene una cuenta" in msg_text.lower() else "error"
        else:
            res["estado"] = "sin_respuesta"
        log(f"  -> {res['estado'].upper()}: {msg_text[:110]}")
    except Exception as e:
        res["estado"] = "excepcion"
        res["mensaje"] = str(e)[:200]
        log(f"  -> EXCEPCION: {res['mensaje']}")
    finally:
        ctx.close()
    return res

def main():
    resultados = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        for i, num in enumerate(NUMS):
            resultados.append(registrar_asesor(browser, num))
            if i < len(NUMS) - 1:
                time.sleep(PAUSA_ENTRE_REGISTROS)
        browser.close()

    with open("/home/user/resumen_registros.json", "w") as f:
        json.dump(resultados, f, ensure_ascii=False, indent=2)

    log("\n===== RESUMEN =====")
    for r in resultados:
        log(f"  asesor{r['num']:03d} ({r['correo']}): {r['estado']}")

if __name__ == "__main__":
    main()
