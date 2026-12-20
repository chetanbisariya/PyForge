# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | ✅ |

## Reporting a vulnerability

Please report security issues privately via GitHub Security Advisories
("Report a vulnerability" on the Security tab) rather than a public issue.
We aim to acknowledge reports within 72 hours.

## Security model

PyForge is a developer tool: it runs your code, your shell, pip and Git —
but only when you explicitly ask it to.

- Workspace code is never executed automatically (no auto-run on open/save;
  syntax checking uses `compile()` and does not execute the file).
- Python, pip and Git are invoked with argument arrays, never shell strings.
- Pip package specs are validated to prevent option injection.
- File operations are confined to the workspace root after canonicalisation,
  so `../` and symlink escapes are rejected.
- The integrated terminal runs your own shell with your own privileges,
  exactly like any terminal emulator.
