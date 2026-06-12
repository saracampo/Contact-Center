#!/usr/bin/env python3
"""
IVR de bienvenida con DTMF real.
Opciones:
  1 -> Cola de soporte (agentes)
  2 -> Broadcast en vivo
"""
import sys
import os

def agi_cmd(command):
    """Envía un comando AGI y devuelve la respuesta de Asterisk."""
    sys.stdout.write(f"{command}\n")
    sys.stdout.flush()
    result = sys.stdin.readline().strip()
    debug(f"  <- {result}")
    return result

def debug(msg):
    print(f"DEBUG IVR: {msg}", file=sys.stderr)

def get_data(prompt_file, timeout_ms=5000, max_digits=1):
    """
    Reproduce un prompt y captura dígitos DTMF.
    Devuelve el dígito presionado o '' si no se presionó ninguno.
    """
    result = agi_cmd(f"GET DATA {prompt_file} {timeout_ms} {max_digits}")
    # Formato: 200 result=<digitos> (timeout)
    if "result=" in result:
        parts = result.split("result=")
        if len(parts) > 1:
            digit = parts[1].split()[0].strip()
            return digit if digit != "-1" else ""
    return ""

def main():
    debug("Iniciando IVR de bienvenida")

    # Leer cabeceras AGI que envía Asterisk (líneas hasta vacía)
    while True:
        line = sys.stdin.readline()
        if not line or line.strip() == "":
            break
        debug(f"header: {line.strip()}")

    # Responder la llamada
    agi_cmd("ANSWER")

    # Capturar dígito mientras se reproduce el audio de bienvenida
    digit = get_data("custom/audio_bienvenida", 7000, 1)
    debug(f"Dígito capturado: '{digit}'")

    # Si no presionó nada, dar una segunda oportunidad
    if not digit:
        digit = get_data("custom/menu_repite", 5000, 1)
        debug(f"Segundo intento: '{digit}'")

    if digit == "1":
        debug("Opción 1: enviando a cola de soporte")
        agi_cmd("SET VARIABLE ivr_opcion 1")
    elif digit == "2":
        debug("Opción 2: enviando a broadcast")
        agi_cmd("SET VARIABLE ivr_opcion 2")
    else:
        debug(f"Opción inválida o sin respuesta: '{digit}'")
        agi_cmd("STREAM FILE custom/opcion_invalida \"\"")
        agi_cmd("SET VARIABLE ivr_opcion 0")

    debug("IVR completado")
    sys.exit(0)

if __name__ == "__main__":
    main()
