---
'@alxwlw/stack': minor
---

A new action, `alxwlw/stack/.github/actions/sidecar@v1`: one step starts a container next to a job (Postgres, Redis,
MinIO), waits until it is ready, hands over `host` and `port`, and removes the container at the end of the job, a
failed or cancelled one included. It works on a runner that itself runs in a container, with the Docker that runs
that container, and on a runner on the machine. Nothing changes for a workflow that does not call it. See
[Service containers](https://github.com/alxwlw/stack#service-containers).
