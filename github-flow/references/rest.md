# When `gh pr` is refused: the REST form

A Claude Code cloud session reaches GitHub through a proxy that [refuses GraphQL](https://code.claude.com/docs/en/cloud-environments#github-proxy). `gh pr`, `gh issue`, `gh label` and `gh repo view` need it, and stop there on `HTTP 403: GitHub GraphQL is not available from Claude Code sessions`. `gh api` passes. The skill's steps do not change: run the REST form of each command it names, from the clone, where `gh` fills `{owner}`, `{repo}` and `{branch}` itself. A list stops at 100 items: ask for the next with `-f page=2`.

| Refused | REST form |
|---|---|
| `gh repo view` | `gh api repos/{owner}/{repo} --jq '{default_branch, visibility}'` |
| `gh label list` | `gh api -X GET repos/{owner}/{repo}/labels -f per_page=100 --jq '.[].name'` |
| `gh issue view` | `gh api repos/{owner}/{repo}/issues/<n> --jq '{title, body, state, labels: [.labels[].name], url: .html_url}'`, then `gh api repos/{owner}/{repo}/issues/<n>/comments` |
| `gh issue list` | `gh api -X GET search/issues -F q='repo:{owner}/{repo} is:issue <keywords>' --jq '.items[] \| {number, state, title}'`, with `is:open` for the open ones |
| `gh issue create` | `gh api repos/{owner}/{repo}/issues -f title='<title>' -F body=@<file> -f 'labels[]=<label>' --jq .html_url`, one `labels[]` per label |
| `gh issue edit` | `gh api -X PATCH repos/{owner}/{repo}/issues/<n> -F body=@<file> --jq .html_url` |
| `gh issue comment`, `gh pr comment` | `gh api repos/{owner}/{repo}/issues/<n>/comments -F body=@<file> --jq .html_url` |
| `gh issue close` | the comment first, then `gh api -X PATCH repos/{owner}/{repo}/issues/<n> -f state=closed -f state_reason=<completed, duplicate or not_planned>` |
| `gh pr view` | on the current branch, `gh api -X GET repos/{owner}/{repo}/pulls -F head='{owner}:{branch}' --jq '.[] \| {number, body, base: .base.ref}'`, which prints nothing when none is open; by number, `gh api repos/{owner}/{repo}/pulls/<n>`, whose `mergeable` is null until GitHub has computed it: ask again |
| `gh pr list` | `gh api -X GET repos/{owner}/{repo}/pulls -f per_page=30 --jq '.[] \| {number, title}'` |
| `gh pr diff` | `gh api repos/{owner}/{repo}/pulls/<n> -H 'Accept: application/vnd.github.diff'`; its files alone, `gh api -X GET repos/{owner}/{repo}/pulls/<n>/files -f per_page=100 --jq '.[] \| "\(.filename) +\(.additions) -\(.deletions)"'` |
| `gh pr checks` | `gh api repos/{owner}/{repo}/commits/<head sha>/check-runs --jq '.check_runs[] \| "\(.name) \(.conclusion)"'` |
| `gh pr create` | `gh api repos/{owner}/{repo}/pulls -f title='<title>' -F head='{branch}' -f base='<base>' -F body=@<file> --jq .html_url`, with `-F draft=true` for a draft |
| `gh pr edit` | `gh api -X PATCH repos/{owner}/{repo}/pulls/<n> -f title='<title>' -F body=@<file> --jq .html_url`, with `-f base=<base>` to move its base |
| `gh pr close` | the comment that says what became of it first, then `gh api -X PATCH repos/{owner}/{repo}/pulls/<n> -f state=closed` |
| `gh pr ready` | `gh api -X POST repos/{owner}/{repo}/pulls/<n>/ccr/ready_for_review`, a route of the proxy |
| `gh pr merge --auto` | `gh api -X PUT repos/{owner}/{repo}/pulls/<n>/ccr/auto_merge -f merge_method=<squash, merge or rebase>`, a route of the proxy |

`gh stack` and `gh pr-artifact` are extensions of other repositories, which the proxy refuses to download: no stack is grouped there. Chain the layers by their bases, with git and the rows above.

## Images

The proxy refuses the upload behind `--attach`. An image goes through the branch instead, in a commit the next one undoes, and the body shows it by the first commit's SHA:

```bash
mkdir pr-images && cp <capture dir>/before.png <capture dir>/after.png pr-images/
git add -f pr-images && git commit -m "docs: images for the pull request"
git rm -rq pr-images && git commit -m "docs: drop the images of the pull request"
git push -u origin HEAD && git rev-parse HEAD~1
```

`![<alt>](https://github.com/<owner>/<repo>/blob/<that sha>/pr-images/before.png?raw=true)`

GitHub keeps the commits of a pull request for good. The image outlives the branch, no later commit takes it back, and whoever reads the code can read it: anyone, on a public repository. Look at each capture before its commit, and leave out one that shows a secret or personal data. A squash merge brings neither commit to the trunk; in a repository that merges otherwise, leave the images out and say so in the report. A clip does not play from there: attach a still of it.
