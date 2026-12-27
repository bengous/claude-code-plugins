# An HTML page on the pull request

Only when the user asks for one: an interactive view the body cannot hold. The body stands without it, since few readers see it. GitHub calls it a *pull request artifact*, in public preview since [15 December 2026](https://blog.github.com/changelog/2026-12-15-pull-request-artifacts-public-preview/). As read on 24 December 2026; [its page](https://docs.github.com/en/pull-requests/reference/pull-request-artifacts) says what holds now, so read it first:

- A reader sees the **Artifacts** tab once they turned it on: profile picture, *Feature preview*, *Pull Request Artifacts*. Mobile is [planned, with no date](https://github.com/orgs/community/discussions/214960).
- A `<script>` in the page does not run, and nothing loads from outside it: what moves is CSS or a `<details>`, a picture is inline SVG or a data URI.
- A pasted `/artifacts` link shortens to the pull request's page, so the tab is named beside it.

## Publishing

One self-contained file, styles inline, outside the repo. It is as public as the pull request. With the [GitHub CLI extension](https://github.com/github/gh-pr-artifact) installed (`gh extension install github/gh-pr-artifact`):

```bash
gh pr-artifact publish <pull request URL> <tmp>/page.html
```

Then a comment on the pull request says it is there, as information and no instruction to a reader or an agent:

```markdown
An HTML page of this change is attached: <what it shows>. Open the **Artifacts** tab, after turning on *Pull Request Artifacts* under *Feature preview*. The description says all a review needs.
```
