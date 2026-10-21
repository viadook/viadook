"""Слова и фразы, по которым в речи респондента видно затруднение (или удовольствие), и слова-паразиты.

Это простой и проверяемый словарь, а не модель: попадание всегда можно показать цитатой. Отрицание перед прилагательным
(«не сложно») снимает попадание. Список расширяется правкой этого файла; язык — русский и английский.
"""

import re
from dataclasses import dataclass
from typing import Literal

HitKind = Literal["confusion", "frustration", "positive"]

# Один и тот же «не» перед словом означает обратное: «не сложно», «не долго»
_NEGATION = re.compile(r"(?:^|\s)(?:не|нет|без|not|no)\s+$")

_PATTERNS: dict[HitKind, list[str]] = {
    "confusion": [
        r"не\s+понима\w*",
        r"не\s+пон[яе]л\w*",
        r"непонятн\w*",
        r"не\s+ясн\w*",
        r"неясн\w*",
        r"запута\w*",
        r"где\s+(?:же\s+|тут\s+|здесь\s+|тут\s+у\s+них\s+)?(?:это|кнопк\w*|найти|нажать|смотреть)",
        r"куда\s+(?:тут\s+|здесь\s+|мне\s+)?(?:нажать|кликнуть|тыкнуть|идти|смотреть|нажимать)",
        r"не\s+(?:могу|получается|удаётся|удается)\s+найти",
        r"не\s+наход\w*",
        r"не\s+вижу",
        r"не\s+знаю\s+(?:куда|как|что|где)",
        r"что\s+это\s+(?:такое|значит|за)",
        r"что\s+(?:тут|здесь)\s+происходит",
        r"зачем\s+(?:это|здесь|тут)",
        r"i\s+(?:don'?t|do\s+not)\s+(?:understand|get\s+it|know\s+(?:where|how|what))",
        r"confus\w*",
        r"where\s+(?:is|do\s+i|can\s+i|should\s+i)",
        r"can'?t\s+find",
        r"not\s+sure",
        r"what\s+(?:is\s+this|does\s+this\s+mean)",
        r"lost",
    ],
    "frustration": [
        r"раздража\w*",
        r"беси\w*",
        r"неудобн\w*",
        r"не\s+работает",
        r"ничего\s+не\s+(?:происходит|работает|меняется)",
        r"ошибк\w*",
        r"завис\w*",
        r"глюч\w*",
        r"тормоз\w*",
        r"опять",
        r"почему\s+(?:так|не|оно\s+не)",
        r"сложно",
        r"трудно",
        r"долго",
        r"медленн\w*",
        r"бесполезн\w*",
        r"ужасн\w*",
        r"странн\w*",
        r"annoying",
        r"frustrat\w*",
        r"hard",
        r"difficult",
        r"slow",
        r"doesn'?t\s+work",
        r"error",
        r"stuck",
        r"weird",
        r"strange",
    ],
    "positive": [
        r"удобн\w*",
        r"нравится",
        r"здорово",
        r"классн\w*",
        r"отлично",
        r"прекрасн\w*",
        r"легко",
        r"круто",
        r"то,?\s+что\s+надо",
        r"nice",
        r"easy",
        r"great",
        r"love",
        r"awesome",
        r"cool",
    ],
}
_COMPILED: list[tuple[HitKind, re.Pattern[str]]] = [
    (kind, re.compile(rf"(?<!\w)(?:{'|'.join(patterns)})(?!\w)", re.IGNORECASE)) for kind, patterns in _PATTERNS.items()
]

_FILLERS = re.compile(
    r"(?<!\w)(?:э+|эм+|мм+|ам+|ээ+|ну\s+как\s+бы|как\s+бы|типа|короче|это\s+самое|um+|uh+|er+|hmm+|you\s+know|i\s+mean)(?!\w)",
    re.IGNORECASE,
)
_REPEAT = re.compile(r"(?<!\w)([а-яa-z]{1,12})\s+\1(?!\w)", re.IGNORECASE)  # «я я», «не не»


@dataclass(frozen=True)
class Hit:
    kind: HitKind
    phrase: str
    start: int  # позиция в нормализованном тексте


def normalize(text: str) -> str:
    return text.lower().replace("ё", "е")


def find_hits(text: str) -> list[Hit]:
    """Попадания по словарю в нормализованном тексте; перекрывающиеся — оставляется первое и самое длинное."""
    text = normalize(text)
    found: list[Hit] = []
    for kind, pattern in _COMPILED:
        for match in pattern.finditer(text):
            if (
                kind != "positive"
                and _NEGATION.search(text[: match.start()])
                and match.group(0)
                in {
                    "сложно",
                    "трудно",
                    "долго",
                    "медленно",
                    "hard",
                    "difficult",
                    "slow",
                }
            ):
                continue
            if kind == "positive" and _NEGATION.search(text[: match.start()]):
                continue  # «не удобно», «не легко»
            found.append(Hit(kind, match.group(0), match.start()))
    found.sort(key=lambda h: (h.start, -len(h.phrase)))
    result: list[Hit] = []
    end = -1
    for hit in found:
        if hit.start >= end:
            result.append(hit)
            end = hit.start + len(hit.phrase)
    return result


def count_fillers(text: str) -> int:
    """Слова-паразиты и повторы слов подряд. Whisper часть их выпускает, поэтому число — нижняя оценка."""
    text = normalize(text)
    return len(_FILLERS.findall(text)) + len(_REPEAT.findall(text))
