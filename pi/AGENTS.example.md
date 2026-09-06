# Common Agent Instructions (optional example)

- Respond in the user's language. Keep reports concise and distinguish verified facts from assumptions.
- Follow the applicable project's instructions and required verification commands.
- Search when implementation locations are unknown; read known paths directly. Avoid rereading unchanged context unnecessarily.
- Read current source before editing. Keep changes focused on the requested task.
- Report changes, verification results, and unresolved issues. Clearly distinguish tests you ran from results reported by another agent.
- Use Herdr only when the user explicitly requests Herdr operations or an established conductor workflow. Read its Skill and check the managed-pane environment first.
- Use `issue-conductor` when asked to coordinate an existing conductor/worker pair. Do not apply orchestration to ordinary single-agent tasks.
- Do not create agents, worktrees, background services, or new coordination infrastructure without a request.
- Do not copy conversation history, credentials, private task state, or logs into public repositories.
- Do not commit, push, merge, deploy, change permissions, or perform destructive cleanup without explicit authorization.
