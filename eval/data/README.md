# Evaluation data

`bugfix_commits_all.json` is copied unchanged from the replication package of:

> Giovanni Rosa, Luca Pascarella, Simone Scalabrino, Rosalia Tufano, Gabriele Bavota, Michele Lanza, Rocco Oliveto.
> *Evaluating SZZ Implementations Through a Developer-informed Oracle.* ICSE 2021.
> Paper: https://arxiv.org/abs/2102.03300
> Replication package (MIT licence): https://doi.org/10.5281/zenodo.5876817, mirrored at https://github.com/grosa1/icse2021-szz-replication-package

Each case is a real bug-fixing commit whose own message names the commit(s) that introduced the bug, checked by hand by the authors. That makes the labels independent of any SZZ implementation, including ours.

The file has 1,115 cases. Its SHA-256 is recorded in `../MANIFEST.json`, and a test fails if it changes.
