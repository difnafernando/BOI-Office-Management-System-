# Run the IVS Office Manager on this computer.
# 1. Keep this file in the SAME folder as index.html, style.css, app.js, config.js
# 2. Double-click it, or open a terminal in the folder and type:  python run_app.py
# The app opens in your browser at http://localhost:8000

import http.server, socketserver, webbrowser, os, threading

PORT = 8000
os.chdir(os.path.dirname(os.path.abspath(__file__)))

handler = http.server.SimpleHTTPRequestHandler
socketserver.TCPServer.allow_reuse_address = True

with socketserver.TCPServer(("", PORT), handler) as server:
    url = f"http://localhost:{PORT}/index.html"
    print("IVS Office Manager is running at", url)
    print("Close this window (or press Ctrl+C) to stop.")
    threading.Timer(1, lambda: webbrowser.open(url)).start()
    server.serve_forever()
