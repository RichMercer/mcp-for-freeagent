# Security policy

Please report vulnerabilities through GitHub private vulnerability reporting: open the repository's Security tab and choose "Report a vulnerability". Do not open a public issue or pull request for a security problem.

Include what you found, how to reproduce it and the version or commit. Never include real FreeAgent tokens, client secrets or accounting data in a report.

Write access is the main risk in this project. A connection with write access can create and update bills, expenses, contacts, categories and bank transaction explanations in the signed-in user's FreeAgent account. The boundary is a three-part check, and all three parts must hold for a write tool to run: the deployment's `ENABLE_WRITE_TOOLS` variable is exactly `true`, the connection's grant scope includes `write`, and the grant's properties record write access. A report that shows any one of these being bypassed, or a write tool that deletes data, sends emails, files returns, makes payments or replaces an attachment, is in scope.

This is a volunteer-maintained project, so responses are best effort. Fixes are released on `main`; deployments update when their owner redeploys.
