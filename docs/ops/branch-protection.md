<!-- docs/ops/branch-protection.md -->

# Proteção da branch `main` (configuração manual no GitHub)

Configure em **Settings → Branches → Branch protection rules** (ou **Rulesets**) para a branch `main`:

## Regras obrigatórias

1. **Require a pull request before merging**
   - Required number of approvals before merging: **1**
   - Dismiss stale pull request approvals when new commits are pushed: **ativado**
   - **Require review from Code Owners**: **ativado** (`.github/CODEOWNERS` cobre todos os caminhos protegidos de `AGENTS.md`)
2. **Require status checks to pass before merging**
   - Require branches to be up to date before merging: **ativado**
   - Status checks obrigatórios (workflow `CI`):
     - `check`
     - `integration`
     - `e2e`
     - `security`
     - `docker-build`
3. **Require conversation resolution before merging**: **ativado**
4. **Do not allow bypassing the above settings**: **ativado** (inclusive administradores)
5. **Restrict force pushes e deleção de branch**: **ativado** (nenhum push direto na `main`)

## Segurança para PRs de fork

- O workflow `ci.yml` usa apenas `pull_request` (nunca `pull_request_target`) com `permissions: contents: read`.
- Em **Settings → Actions → General → Fork pull request workflows**, manter: *Require approval for first-time contributors* e *Read repository contents and packages permissions*.
