Bob skills
==========
A skill is a folder containing SKILL.md (same format as Claude Code skills):

  skills/<folder>/SKILL.md

  ---
  name: my-skill
  description: One line saying when to use it
  ---
  Markdown instructions here. Other files in the folder can be read with read_file.

Bob scans, on every request: bob/skills/*/SKILL.md, %USERPROFILE%\.claude\skills\*\SKILL.md,
and each folder listed under Settings > Skills (each scanned as <dir>/*/SKILL.md).
The model sees name + description and calls load_skill when a task matches.
Typing /<name> at the start of a message inlines that skill into the message.
