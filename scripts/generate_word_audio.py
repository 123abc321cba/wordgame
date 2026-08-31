#!/usr/bin/env python3
"""Generate missing MP3 pronunciation files for the word-game dictionary."""

import asyncio
import json
import os
from pathlib import Path

import edge_tts


ROOT = Path(__file__).resolve().parents[1]
WORDS_FILE = ROOT / "data" / "words.json"
OUTPUT_DIR = ROOT / "public" / "audio" / "words"
VOICE = os.getenv("WORD_AUDIO_VOICE", "en-US-JennyNeural")
RATE = os.getenv("WORD_AUDIO_RATE", "-12%")
CONCURRENCY = int(os.getenv("WORD_AUDIO_CONCURRENCY", "6"))


async def generate(word: dict, semaphore: asyncio.Semaphore) -> tuple[str, bool, str]:
    word_id = str(word["id"])
    text = str(word["word"]).strip()
    target = OUTPUT_DIR / f"{word_id}.mp3"
    if target.exists() and target.stat().st_size > 500:
        return word_id, True, "cached"

    temp = target.with_suffix(".mp3.tmp")
    async with semaphore:
        for attempt in range(1, 4):
            try:
                await edge_tts.Communicate(text, VOICE, rate=RATE).save(str(temp))
                if temp.stat().st_size <= 500:
                    raise RuntimeError("generated audio is unexpectedly small")
                temp.replace(target)
                return word_id, True, "generated"
            except Exception as exc:
                temp.unlink(missing_ok=True)
                if attempt == 3:
                    return word_id, False, f"{text}: {exc}"
                await asyncio.sleep(attempt * 1.5)
    return word_id, False, text


async def main() -> None:
    data = json.loads(WORDS_FILE.read_text(encoding="utf-8"))
    words = data if isinstance(data, list) else data.get("words", list(data.values()))
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    semaphore = asyncio.Semaphore(CONCURRENCY)
    results = []
    for start in range(0, len(words), 100):
        batch = words[start : start + 100]
        results.extend(await asyncio.gather(*(generate(word, semaphore) for word in batch)))
        generated = sum(ok and state == "generated" for _, ok, state in results)
        cached = sum(ok and state == "cached" for _, ok, state in results)
        failed = sum(not ok for _, ok, _ in results)
        print(f"progress={min(start + len(batch), len(words))}/{len(words)} generated={generated} cached={cached} failed={failed}", flush=True)

    failures = [f"{word_id}: {state}" for word_id, ok, state in results if not ok]
    if failures:
        (OUTPUT_DIR / "failures.log").write_text("\n".join(failures) + "\n", encoding="utf-8")
        raise SystemExit(f"Failed to generate {len(failures)} audio files")
    (OUTPUT_DIR / "failures.log").unlink(missing_ok=True)


if __name__ == "__main__":
    asyncio.run(main())
