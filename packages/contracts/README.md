# Общие контракты

`viadook_contracts.jobs` — протокол HTTP/SSE обработки v1: ObjectRef, InputBundle, JobRequest, JobSnapshot, JobEvent.
`analysis_report` и `analysis_signals` — форматы результатов, одинаковые для API и обработчика.
Зависимость только Pydantic; импортов приложений и БД нет. Оба приложения устанавливают пакет через uv local source.

Модели строгие (`extra=forbid`), несовместимые изменения требуют новой `schema_version` и совместимых потребителей.
Схемы результатов пересобираются `make analysis-schemas` из корня и проверяются тестами обработчика.
Протокол: [PROCESSING.md](../../docs/architecture/PROCESSING.md).
