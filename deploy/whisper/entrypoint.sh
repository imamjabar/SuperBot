#!/bin/sh
set -eu

MODEL_FILE="${WHISPER_MODEL_FILE:-ggml-base-q5_1.bin}"
MODEL_PATH="${WHISPER_MODEL_PATH:-/models/${MODEL_FILE}}"
MODEL_NAME="$(basename "$MODEL_PATH")"
MODEL_URL="${WHISPER_MODEL_URL:-https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL_NAME}}"
THREADS="${WHISPER_THREADS:-2}"
LANGUAGE="${WHISPER_LANGUAGE:-auto}"

# Official Git LFS SHA-256 digests from ggerganov/whisper.cpp.
expected_sha256() {
  case "$1" in
    ggml-base-q5_1.bin)  printf '%s' "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898" ;;
    ggml-small-q5_1.bin) printf '%s' "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb" ;;
    *) printf '%s' "" ;;
  esac
}

if [ "${WHISPER_MODEL_SHA256+set}" = "set" ]; then
  MODEL_SHA256="$WHISPER_MODEL_SHA256"
else
  MODEL_SHA256="$(expected_sha256 "$MODEL_NAME")"
fi

if [ ! -f "$MODEL_PATH" ]; then
  mkdir -p "$(dirname "$MODEL_PATH")"
  TMP_PATH="${MODEL_PATH}.part"
  rm -f "$TMP_PATH"
  echo "Downloading Whisper model from ${MODEL_URL}..." >&2
  curl -fsSL --retry 3 --retry-delay 2 -o "$TMP_PATH" "$MODEL_URL"
  if [ -n "$MODEL_SHA256" ]; then
    if ! printf '%s  %s\n' "$MODEL_SHA256" "$TMP_PATH" | sha256sum -c - >&2; then
      rm -f "$TMP_PATH"
      echo "Whisper model SHA-256 verification failed." >&2
      exit 1
    fi
  fi
  mv "$TMP_PATH" "$MODEL_PATH"
fi

exec /usr/local/bin/whisper-server \
  --host 0.0.0.0 \
  --port 8080 \
  --model "$MODEL_PATH" \
  --threads "$THREADS" \
  --beam-size 1 \
  --best-of 1 \
  --no-timestamps \
  --language "$LANGUAGE" \
  "$@"
