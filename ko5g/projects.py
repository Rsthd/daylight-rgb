"""Projects: named, ordered lists of library scenes, loaded onto the sign in one go.

Stored in ~/.config/ko5g/projects.json. The order decides the content numbers.
"""
from __future__ import annotations

import json
import os

PATH = os.path.expanduser("~/.config/ko5g/projects.json")


def load() -> list:
    try:
        with open(PATH, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def _write(items: list):
    os.makedirs(os.path.dirname(PATH), exist_ok=True)
    tmp = PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(items, f, ensure_ascii=False, indent=1)
    os.replace(tmp, PATH)


def save(name: str, scenes: list, valid) -> list:
    """Create or overwrite a project. valid: predicate for a scene name."""
    name = str(name).strip()[:60]
    if not name:
        raise ValueError("Name des Projekts fehlt")
    if not isinstance(scenes, list) or not scenes or not all(isinstance(s, str) and valid(s) for s in scenes):
        raise ValueError("Ein Projekt braucht mindestens eine Animation aus der Bibliothek")
    items = [p for p in load() if p["name"] != name] + [{"name": name, "scenes": scenes}]
    items.sort(key=lambda p: p["name"].lower())
    _write(items)
    return items


def delete(name: str) -> list:
    items = [p for p in load() if p["name"] != name]
    _write(items)
    return items
