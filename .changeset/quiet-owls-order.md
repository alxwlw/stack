---
'@alxwlw/stack-engine': patch
---

Fix: `publish` publishes a package after every package of the repository it depends on, not in the alphabetical order of the directories, so a publish that stops half way leaves no version that cannot be installed. Packages that depend on each other are the exception: between them the gap stays until the tag is run again.
