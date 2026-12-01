Available skills were left out of the system prompt and are provided below for this session. Whenever a task matches any listed skill, you MUST read `skill://<name>` prior to starting work.
<skills>
{% for skill in skills %}
- {{ skill.name }}: {{ skill.description }}
{% endfor %}
</skills>
