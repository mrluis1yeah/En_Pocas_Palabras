"""Procesador manual de noticias: RSS en Vercel -> Neon -> Ollama local."""
import os
import queue
import subprocess
import threading
import tkinter as tk
from tkinter import messagebox

import psycopg2
from psycopg2.extras import RealDictCursor
import requests

OLLAMA_URL = "http://localhost:11434/api/generate"
OLLAMA_MODEL = "llama3.2"
CRON_ENDPOINT = os.getenv("VERCEL_CRON_ENDPOINT", "https://TU-PROYECTO.vercel.app/api/cron")
CRON_SECRET = os.getenv("CRON_SECRET", "PEGA_AQUI_TU_CRON_SECRET")
DATABASE_URL = os.getenv("DATABASE_URL", "PEGA_AQUI_TU_DATABASE_URL_DE_NEON")
MAX_AUTO_RETRIES = 2


class NewsProcessorApp:
    def __init__(self, root):
        self.root = root
        self.root.title("Procesador de noticias")
        self.root.resizable(False, False)

        self.stop_event = threading.Event()
        self.messages = queue.Queue()

        # Canal de decisión manual cuando falla el resumen de una noticia:
        # "retry" | "skip" | "finish"
        self.action_queue = queue.Queue()
        self.awaiting_decision = False

        self.auto_retry_var = tk.BooleanVar(value=True)
        self.pin_var = tk.BooleanVar(value=False)

        self.root.protocol("WM_DELETE_WINDOW", self.request_finish)

        frame = tk.Frame(root, padx=20, pady=16)
        frame.pack(fill="both", expand=True)

        # Fila superior de switches: Fijar e Intentar automático
        switches_frame = tk.Frame(frame)
        switches_frame.pack(fill="x", pady=(0, 10))

        self.pin_switch = tk.Checkbutton(
            switches_frame,
            text="Fijar ventana",
            variable=self.pin_var,
            command=self.toggle_pin,
            font=("Segoe UI", 9, "bold")
        )
        self.pin_switch.pack(side="left")

        self.auto_retry_switch = tk.Checkbutton(
            switches_frame,
            text="Intentar automático",
            variable=self.auto_retry_var,
            font=("Segoe UI", 9, "bold")
        )
        self.auto_retry_switch.pack(side="right")

        # Estado actual
        self.status = tk.Label(
            frame,
            text="Preparado para iniciar…",
            width=52,
            height=4,
            wraplength=390,
            justify="center",
            font=("Segoe UI", 10)
        )
        self.status.pack(pady=(0, 14))

        # Botones de recuperación ante fallo: Reintentar y Omitir
        recovery_frame = tk.Frame(frame)
        recovery_frame.pack(pady=(0, 10))

        self.retry_button = tk.Button(
            recovery_frame,
            text="Reintentar",
            command=self.request_retry,
            width=16,
            height=1,
            font=("Segoe UI", 10, "bold"),
            bg="#2b6cb0",
            fg="white",
            activebackground="#23578c",
            state="disabled"
        )
        self.retry_button.pack(side="left", padx=(0, 8))

        self.skip_button = tk.Button(
            recovery_frame,
            text="Omitir",
            command=self.request_skip,
            width=16,
            height=1,
            font=("Segoe UI", 10, "bold"),
            bg="#718096",
            fg="white",
            activebackground="#4a5568",
            state="disabled"
        )
        self.skip_button.pack(side="left")

        # Botón principal: Finalizar
        self.finish_button = tk.Button(
            frame,
            text="Finalizar",
            command=self.request_finish,
            width=28,
            height=2,
            font=("Segoe UI", 11, "bold"),
            bg="#a83245",
            fg="white",
            activebackground="#842638"
        )
        self.finish_button.pack()

        self.center_window(430, 235)
        self.worker = threading.Thread(target=self.run_pipeline, daemon=True)
        self.worker.start()
        self.root.after(150, self.poll_messages)

    def center_window(self, width, height):
        self.root.update_idletasks()
        x = (self.root.winfo_screenwidth() - width) // 2
        y = (self.root.winfo_screenheight() - height) // 2
        self.root.geometry(f"{width}x{height}+{x}+{y}")

    def toggle_pin(self):
        self.root.attributes("-topmost", bool(self.pin_var.get()))

    def set_status(self, text):
        self.messages.put(("status", text))

    def set_recovery_enabled(self, enabled):
        self.messages.put(("recovery", enabled))

    def request_retry(self):
        if self.awaiting_decision:
            self.set_recovery_enabled(False)
            self.action_queue.put("retry")

    def request_skip(self):
        if self.awaiting_decision:
            self.set_recovery_enabled(False)
            self.action_queue.put("skip")

    def request_finish(self):
        if not self.stop_event.is_set():
            self.stop_event.set()
            self.finish_button.config(state="disabled", text="Finalizando…")
            self.set_recovery_enabled(False)
            if self.awaiting_decision:
                self.action_queue.put("finish")
                self.set_status("Finalizando y cerrando…")
            else:
                self.set_status("Se terminará la noticia en curso y luego se finalizará…")

    def wait_for_manual_decision(self, title, reason):
        """Pausa el hilo de trabajo hasta que el usuario elija Reintentar, Omitir o Finalizar."""
        self.awaiting_decision = True
        self.set_recovery_enabled(True)
        self.set_status(
            f"Error en: {title[:55]}\n{reason[:120]}\nElige Reintentar, Omitir o Finalizar."
        )
        while True:
            if self.stop_event.is_set():
                self.awaiting_decision = False
                self.set_recovery_enabled(False)
                return "finish"
            try:
                decision = self.action_queue.get(timeout=0.2)
                self.awaiting_decision = False
                return decision
            except queue.Empty:
                continue

    def poll_messages(self):
        try:
            while True:
                kind, value = self.messages.get_nowait()
                if kind == "status":
                    self.status.config(text=value)
                elif kind == "recovery":
                    state = "normal" if value else "disabled"
                    self.retry_button.config(state=state)
                    self.skip_button.config(state=state)
                elif kind == "done":
                    self.root.destroy()
                    return
                elif kind == "error":
                    messagebox.showerror("Procesador de noticias", value)
                    self.root.destroy()
                    return
        except queue.Empty:
            pass
        self.root.after(150, self.poll_messages)

    def validate_config(self):
        missing = []
        if not DATABASE_URL or DATABASE_URL.startswith("PEGA_AQUI"):
            missing.append("DATABASE_URL")
        if not CRON_SECRET or CRON_SECRET.startswith("PEGA_AQUI"):
            missing.append("CRON_SECRET")
        if "TU-PROYECTO" in CRON_ENDPOINT:
            missing.append("VERCEL_CRON_ENDPOINT")
        if missing:
            raise RuntimeError("Configura estas variables de entorno antes de ejecutar: " + ", ".join(missing))

    def trigger_vercel_rss(self):
        if self.stop_event.is_set():
            return
        self.set_status("1/2 · Consultando RSS mediante Vercel…")
        command = [
            "curl.exe", "--fail", "--silent", "--show-error", "--max-time", "180",
            "-X", "POST", CRON_ENDPOINT,
            "-H", f"Authorization: Bearer {CRON_SECRET}",
            "-H", "Accept: application/json"
        ]
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
        )
        try:
            while process.poll() is None:
                if self.stop_event.wait(0.2):
                    process.terminate()
                    try:
                        process.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        process.kill()
                    return
            stdout, stderr = process.communicate()
        except Exception:
            if process.poll() is None:
                process.kill()
            raise
        if process.returncode != 0:
            detail = (stderr or stdout or "curl.exe terminó con error").strip()
            raise RuntimeError("Falló la recolección RSS: " + detail[:1200])
        self.set_status("RSS actualizado. Preparando noticias pendientes…")

    @staticmethod
    def make_prompt(title, original):
        # El prompt solicita 2 párrafos, pero el validador tolera 1, 2 o 3 párrafos.
        return (
            "Resume la noticia en español, con fidelidad al texto y sin inventar datos. "
            "Entrega ESTRICTAMENTE DOS PÁRRAFOS, ni uno más ni uno menos. "
            "Separa los dos párrafos con un único salto de línea en blanco. "
            "No uses títulos, viñetas, numeración, introducciones ni conclusiones. "
            "Cada párrafo debe ser claro, informativo y autónomo.\n\n"
            f"TÍTULO: {title}\n\nTEXTO ORIGINAL:\n{original}"
        )

    @staticmethod
    def validate_paragraphs(text):
        """Acepta 1, 2 o 3 párrafos y los normaliza separados por una línea en blanco."""
        paragraphs = [
            part.strip()
            for part in text.replace("\r\n", "\n").split("\n\n")
            if part.strip()
        ]
        if len(paragraphs) not in (1, 2, 3):
            raise ValueError(
                f"Ollama devolvió {len(paragraphs)} párrafos (se toleran entre 1 y 3)."
            )
        return "\n\n".join(paragraphs)

    def summarize(self, title, original):
        response = requests.post(
            OLLAMA_URL,
            json={
                "model": OLLAMA_MODEL,
                "prompt": self.make_prompt(title, original),
                "stream": False,
                "options": {"temperature": 0.2}
            },
            timeout=(10, 300)
        )
        response.raise_for_status()
        payload = response.json()
        generated = str(payload.get("response", "")).strip()
        if not generated:
            raise RuntimeError("Ollama devolvió una respuesta vacía.")
        return self.validate_paragraphs(generated)

    def process_single_article(self, index, total, article):
        """Procesa una noticia con soporte de reintento automático, reintento manual u omitir."""
        title = article["titulo"]
        original = article["noticia_original"]
        auto_attempts = 0

        while not self.stop_event.is_set():
            attempt_label = f" (reintento {auto_attempts})" if auto_attempts > 0 else ""
            self.set_status(f"Resumiendo {index} de {total}{attempt_label}: {title[:60]}")
            try:
                return "saved", self.summarize(title, original)
            except Exception as exc:
                reason = str(exc)
                if self.stop_event.is_set():
                    return "finish", None

                if self.auto_retry_var.get() and auto_attempts < MAX_AUTO_RETRIES:
                    auto_attempts += 1
                    self.set_status(
                        f"Reintento automático {auto_attempts}/{MAX_AUTO_RETRIES} en {index}/{total}: {reason[:80]}"
                    )
                    if self.stop_event.wait(1.0):
                        return "finish", None
                    continue

                decision = self.wait_for_manual_decision(title, reason)
                if decision == "retry":
                    auto_attempts = 0
                    continue
                if decision == "skip":
                    self.set_status(f"Omitida noticia {index} de {total}: {title[:60]}")
                    return "skipped", None
                return "finish", None

        return "finish", None

    def run_pipeline(self):
        connection = None
        try:
            self.validate_config()
            self.trigger_vercel_rss()
            if self.stop_event.is_set():
                self.messages.put(("done", None))
                return

            self.set_status("2/2 · Conectando con Neon y buscando pendientes…")
            connection = psycopg2.connect(DATABASE_URL, connect_timeout=15, sslmode="require")
            connection.autocommit = False
            with connection.cursor(cursor_factory=RealDictCursor) as cursor:
                cursor.execute(
                    "SELECT id, titulo, noticia_original FROM noticias "
                    "WHERE COALESCE(BTRIM(resumen_corto), '') = '' "
                    "AND COALESCE(BTRIM(noticia_original), '') <> '' "
                    "ORDER BY fecha_publicacion DESC, id DESC"
                )
                pending = cursor.fetchall()

            total = len(pending)
            if total == 0:
                self.set_status("No hay noticias pendientes. Todo está actualizado.")
                self.messages.put(("done", None))
                return

            completed = 0
            skipped = 0
            for index, article in enumerate(pending, start=1):
                if self.stop_event.is_set():
                    break

                outcome, summary = self.process_single_article(index, total, article)
                if outcome == "finish":
                    break
                if outcome == "skipped":
                    skipped += 1
                    continue

                with connection.cursor() as cursor:
                    cursor.execute(
                        "UPDATE noticias SET resumen_corto = %s "
                        "WHERE id = %s AND COALESCE(BTRIM(resumen_corto), '') = ''",
                        (summary, article["id"])
                    )
                connection.commit()
                completed += 1
                self.set_status(f"Guardadas {completed} de {total} noticias…")

                if self.stop_event.is_set():
                    break

            if self.stop_event.is_set():
                self.set_status(
                    f"Finalizado de forma segura. Guardadas: {completed} | Omitidas: {skipped}."
                )
            else:
                self.set_status(
                    f"Completado. Guardadas: {completed} | Omitidas: {skipped}."
                )
            self.messages.put(("done", None))
        except Exception as exc:
            if connection:
                connection.rollback()
            self.messages.put(("error", str(exc)))
        finally:
            if connection:
                connection.close()


if __name__ == "__main__":
    window = tk.Tk()
    app = NewsProcessorApp(window)
    window.mainloop()