#!/usr/bin/env python3
"""
MetricsEdu Real-Time DeepFace API Service (https://github.com/serengil/deepface)
Exposes REST API endpoints:
- GET  /           -> Service Health & Models Info
- POST /represent  -> Extract face embeddings & facial_area bounding boxes
- POST /verify     -> 1:1 Face Verification
"""

import os
import base64
import tempfile
from flask import Flask, request, jsonify

app = Flask(__name__)

DEEPFACE_INSTALLED = False
try:
    from deepface import DeepFace
    DEEPFACE_INSTALLED = True
    print("[DeepFace API] serengil/deepface initialized successfully.")
except ImportError:
    print("[DeepFace API] 'deepface' package not installed. Run: pip install -r requirements.txt")

DEFAULT_MODEL = os.environ.get("DEEPFACE_MODEL", "Facenet512")
DEFAULT_DETECTOR = os.environ.get("DEEPFACE_DETECTOR", "retinaface")
PORT = int(os.environ.get("PORT", os.environ.get("DEEPFACE_PORT", 5005)))


def decode_image_data(img_input):
    if not img_input:
        return None
    if isinstance(img_input, str) and os.path.exists(img_input):
        return img_input
    if isinstance(img_input, str) and (img_input.startswith("data:image/") or len(img_input) > 200):
        try:
            if "," in img_input:
                img_input = img_input.split(",", 1)[1]
            img_bytes = base64.b64decode(img_input)
            temp = tempfile.NamedTemporaryFile(delete=False, suffix=".jpg")
            try:
                from PIL import Image
                import io
                pil_img = Image.open(io.BytesIO(img_bytes)).convert("RGB")
                pil_img.save(temp.name, format="JPEG", quality=92)
            except Exception:
                temp.write(img_bytes)
            temp.close()
            return temp.name
        except Exception as e:
            print(f"[DeepFace API] Base64 decode error: {e}")
            return None
    return img_input


@app.after_request
def add_cors_headers(response):
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    return response


@app.route("/", methods=["GET", "OPTIONS"])
def index():
    if request.method == "OPTIONS":
        return "", 200
    return jsonify({
        "status": "online",
        "service": "MetricsEdu DeepFace API (serengil/deepface)",
        "deepface_installed": DEEPFACE_INSTALLED,
        "default_model": DEFAULT_MODEL,
        "default_detector": DEFAULT_DETECTOR
    })


@app.route("/represent", methods=["POST", "OPTIONS"])
def represent_endpoint():
    if request.method == "OPTIONS":
        return "", 200
    if not DEEPFACE_INSTALLED:
        return jsonify({"error": "DeepFace package not installed", "results": []}), 503

    data = request.get_json(force=True, silent=True) or {}
    img_data = data.get("img") or data.get("img_path")
    model_name = data.get("model_name", DEFAULT_MODEL)
    detector_backend = data.get("detector_backend", DEFAULT_DETECTOR)
    enforce_detection = data.get("enforce_detection", False)

    if not img_data:
        return jsonify({"error": "No image provided.", "results": []}), 400

    temp_path = decode_image_data(img_data)
    if not temp_path:
        return jsonify({"error": "Invalid image payload.", "results": []}), 400

    try:
        backends = list(dict.fromkeys([
            detector_backend,
            "retinaface",
            "scrfd",
            "mtcnn",
            "ssd",
            "opencv",
        ]))
        representations = []
        for backend in backends:
            try:
                representations = DeepFace.represent(
                    img_path=temp_path,
                    model_name=model_name,
                    detector_backend=backend,
                    enforce_detection=True
                )
                if representations:
                    break
            except Exception as backend_error:
                print(f"[DeepFace API] Detector '{backend}' failed: {backend_error}")
        results = []
        for rep in representations:
            area = rep.get("facial_area", {})
            conf = rep.get("face_confidence", 0.0)
            if conf is None or conf < 0.65:
                continue
            w = area.get("w", 0) or 0
            h = area.get("h", 0) or 0
            if w < 20 or h < 20:
                continue
            results.append({
                "embedding": rep.get("embedding", []),
                "facial_area": area,
                "face_confidence": conf
            })
        return jsonify({"results": results})
    except Exception as e:
        print(f"[DeepFace API] Represent error: {e}")
        return jsonify({"error": str(e), "results": []}), 500
    finally:
        if temp_path and os.path.exists(temp_path) and temp_path.startswith(tempfile.gettempdir()):
            try:
                os.remove(temp_path)
            except OSError:
                pass


@app.route("/verify", methods=["POST", "OPTIONS"])
def verify_endpoint():
    if request.method == "OPTIONS":
        return "", 200
    if not DEEPFACE_INSTALLED:
        return jsonify({"error": "DeepFace package not installed"}), 503

    data = request.get_json(force=True, silent=True) or {}
    img1 = data.get("img1_path") or data.get("img1")
    img2 = data.get("img2_path") or data.get("img2")
    model_name = data.get("model_name", DEFAULT_MODEL)
    detector_backend = data.get("detector_backend", DEFAULT_DETECTOR)

    if not img1 or not img2:
        return jsonify({"error": "Both 'img1_path' and 'img2_path' are required."}), 400

    temp1 = decode_image_data(img1)
    temp2 = decode_image_data(img2)
    try:
        result = DeepFace.verify(
            img1_path=temp1,
            img2_path=temp2,
            model_name=model_name,
            detector_backend=detector_backend,
            enforce_detection=False
        )
        return jsonify({
            "verified": bool(result.get("verified", False)),
            "distance": float(result.get("distance", 0.0)),
            "threshold": float(result.get("threshold", 0.30)),
            "model": result.get("model", model_name)
        })
    except Exception as e:
        print(f"[DeepFace API] Verify error: {e}")
        return jsonify({"error": str(e)}), 500
    finally:
        for p in [temp1, temp2]:
            if p and os.path.exists(p) and p.startswith(tempfile.gettempdir()):
                try:
                    os.remove(p)
                except OSError:
                    pass


if __name__ == "__main__":
    if DEEPFACE_INSTALLED:
        try:
            DeepFace.build_model(DEFAULT_MODEL)
            print(f"[DeepFace API] Pre-warmed model '{DEFAULT_MODEL}'.")
        except Exception as warm_err:
            print(f"[DeepFace API] Model pre-warm skipped: {warm_err}")
    app.run(host="0.0.0.0", port=PORT, debug=False)
