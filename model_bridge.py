import json, os, sys, time, urllib.request

# stdin: {"prompt": str, "cache_key": str}
# stdout: {"text", "usage", "latency_ms", "model"}
# Configure any OpenAI-compatible endpoint via environment:
#   MODEL_API_BASE (default https://api.openai.com/v1)
#   MODEL_API_KEY  (required)
#   MODEL_NAME     (default gpt-4o-mini)
req_in = json.load(sys.stdin)
base = os.environ.get("MODEL_API_BASE", "https://api.openai.com/v1").rstrip("/")
key = os.environ.get("MODEL_API_KEY", "")
model = os.environ.get("MODEL_NAME", "gpt-4o-mini")
if not key:
    print(json.dumps({"error": "MODEL_API_KEY not set"}))
    sys.exit(1)
body = json.dumps({
    "model": model, "stream": True,
    "messages": [{"role": "user", "content": req_in["prompt"]}],
    "stream_options": {"include_usage": True},
}).encode()
req = urllib.request.Request(
    base + "/chat/completions", data=body,
    headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"})
out, usage, t0 = [], None, time.time()
with urllib.request.urlopen(req, timeout=300) as r:
    for line in r:
        line = line.decode().strip()
        if not line.startswith("data:"):
            continue
        d = line[5:].strip()
        if d == "[DONE]":
            break
        j = json.loads(d)
        if j.get("usage"):
            usage = j["usage"]
        for c in j.get("choices", []):
            t = c.get("delta", {}).get("content")
            if t:
                out.append(t)
print(json.dumps({"text": "".join(out), "usage": usage, "model": model,
                  "latency_ms": round((time.time() - t0) * 1000)}))
