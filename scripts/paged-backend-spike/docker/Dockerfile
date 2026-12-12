# Reproducible WeasyPrint 70 backend environment for the paged-backend spike.
#
# WeasyPrint needs a Pango/HarfBuzz/fontconfig stack that is *not* installable by
# plain `pip` on any OS. On Linux it comes from the distro packages; on Windows it
# requires a GTK3 runtime (see docs/PAGED-BACKEND-SPIKE.md).
#
# Build:  docker build -t paged-spike-weasyprint scripts/paged-backend-spike/docker
# Run:    docker run --rm -v "<repo>/scripts/paged-backend-spike:/work" \
#                        -w /work paged-spike-weasyprint \
#                        fixture/document.html out/weasyprint.pdf
FROM python:3.12-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libpango-1.0-0 \
      libpangoft2-1.0-0 \
      libharfbuzz-subset0 \
      libfontconfig1 \
      fonts-noto-cjk \
      fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir weasyprint==70.0

WORKDIR /work
ENTRYPOINT ["python", "-m", "weasyprint"]
