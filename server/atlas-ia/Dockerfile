FROM python:3.11-slim@sha256:d53230baf257e695b3d3096b8bfe47bb24ebde171eb74b9d3c5164cf017849cf
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 TOKENIZERS_PARALLELISM=false PYTHONDONTWRITEBYTECODE=1
RUN pip install --no-cache-dir --only-binary=:all: onnxruntime==1.20.1 numpy==1.26.4 tokenizers==0.20.3
USER 65534:65534
CMD ["python","-u","/app/semantic.py"]
