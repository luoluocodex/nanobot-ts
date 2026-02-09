---
name: weather
description: Get current weather and forecast without API key.
metadata: '{"nanobot":{"requires":{"bins":["curl"]}}}'
---

# Weather

Use free weather endpoints.

## wttr.in

```bash
curl -s "wttr.in/London?format=3"
curl -s "wttr.in/London?format=%l:+%c+%t+%h+%w"
```

## Open-Meteo fallback

```bash
curl -s "https://api.open-meteo.com/v1/forecast?latitude=51.5&longitude=-0.12&current_weather=true"
```
