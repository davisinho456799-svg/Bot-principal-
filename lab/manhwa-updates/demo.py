"""Demonstração local, sem token, cliente Discord ou serviço de coleta."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
from manhwa_bot.ui.components.notifications import build_chapter_update_view


def release(number, position):
    return {
        "website_key": "demo",
        "url_name": "farol",
        "series_title": "O Farol de Inverno",
        "series_url": "https://example.invalid/farol",
        "cover_url": "https://example.invalid/capa.png",
        "action_token": f"demo{position:08d}",
        "chapter": {
            "index": position,
            "name": f"Capítulo {number}",
            "url": f"https://example.invalid/farol/{number}",
            "is_premium": False,
        },
    }


if __name__ == "__main__":
    view = build_chapter_update_view(
        release("40", 1), additional_chapters=[release("41", 2), release("42", 3)]
    )
    print(json.dumps(view.to_components(), indent=2, ensure_ascii=False))
