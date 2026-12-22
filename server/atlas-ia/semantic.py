"""Atlas: similaridade local de perguntas e cabeçalhos, sem persistir consultas."""
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

opts = ort.SessionOptions()
opts.intra_op_num_threads = 1
opts.inter_op_num_threads = 1
model = ort.InferenceSession('/models/model.onnx', opts, providers=['CPUExecutionProvider'])
tokenizer = Tokenizer.from_file('/models/tokenizer.json')
tokenizer.enable_truncation(max_length=64)
tokenizer.no_padding()


def vector(text):
    ids = np.asarray([tokenizer.encode(text).ids], dtype=np.int64)
    inputs = {'input_ids': ids, 'attention_mask': np.ones_like(ids), 'token_type_ids': np.zeros_like(ids)}
    hidden = model.run(None, {field.name: inputs[field.name] for field in model.get_inputs()})[0]
    mean = hidden[0].mean(axis=0)
    return mean / max(np.linalg.norm(mean), 1e-9)


with open('/app/topics.json', encoding='utf8') as f:
    topics = json.load(f)
index = {}
for mode, entries in topics.items():
    labels = [(key, sample) for key, samples in entries.items() for sample in samples]
    index[mode] = ([key for key, _ in labels], np.stack([vector(sample) for _, sample in labels]))


def rank(mode, text):
    keys, matrix = index[mode]
    best = {}
    for key, score in zip(keys, matrix @ vector(text)):
        best[key] = max(best.get(key, -1), round(float(score), 4))
    return sorted(best.items(), key=lambda item: -item[1])[:3]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, data):
        encoded = json.dumps(data).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self):
        if self.path == '/health':
            self.send({'ready': True})
        else:
            self.send_error(404)

    def do_POST(self):
        self.connection.settimeout(5)
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if self.path != '/rank' or not 0 < size <= 8192:
                return self.send_error(400)
            payload = json.loads(self.rfile.read(size))
            texts, mode = payload['texts'], payload['mode']
            if mode not in index or not isinstance(texts, list) or not 1 <= len(texts) <= 16:
                return self.send_error(400)
            if not all(isinstance(s, str) and 0 < len(s) <= 800 for s in texts):
                return self.send_error(400)
            self.send([rank(mode, text) for text in texts])
        except (KeyError, ValueError, TypeError):
            self.send_error(400)


print('Atlas IA pronto')
HTTPServer(('0.0.0.0', 8080), Handler).serve_forever()
