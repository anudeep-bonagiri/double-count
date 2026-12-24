#!/bin/sh
# Collect the numbers the submission may quote. Writes docs/facts.json. Add project-specific lines as the build grows.
cd "$(dirname "$0")/.."
commits=$(git rev-list --count HEAD 2>/dev/null || echo 0)
first=$(git log --reverse --format=%cI 2>/dev/null | head -1)
last=$(git log -1 --format=%cI 2>/dev/null)
files=$(git ls-files 2>/dev/null | wc -l | tr -d ' ')
loc=$(git ls-files 2>/dev/null | grep -Ev '(lock|\.json|\.md|\.svg|\.png|\.jpg|\.mp4)$' | xargs cat 2>/dev/null | wc -l | tr -d ' ')
tests=$(git ls-files 2>/dev/null | grep -Eci '(test|spec)\.')
deps=$( (test -f package.json && node -e "const p=require('./package.json');console.log(Object.keys({...p.dependencies,...p.devDependencies}).length)" 2>/dev/null) || (test -f requirements.txt && grep -cv '^#' requirements.txt) || echo 0)
printf '{"commits": %s, "first_commit": "%s", "last_commit": "%s", "tracked_files": %s, "lines_of_code": %s, "test_files": %s, "dependencies": %s}\n' \
  "$commits" "$first" "$last" "$files" "$loc" "$tests" "$deps" | tee docs/facts.json
