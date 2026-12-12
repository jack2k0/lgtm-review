# S-57 archive integrity

S-57 builds on the checkout and permission guards from S-48. It protects archive publication against short copies and concurrent writers. The archive and title-cache guards protect every session root plus the nearest physical checkout ancestor of the selected directory.

One phase covers core archive publication, the CLI guards and synthetic regression tests. The published file stays atomic and private. A busy publication lock preserves any existing archive and produces a warning if it times out. Once the lock is released, a retry can publish the complete copy.

Checkout lookup follows the physical directory tree and recognizes both regular and linked worktrees. It preserves path whitespace and works independently of Git lookup settings. If the boundary cannot be checked, archive refuses to write and the server starts with the title cache disabled.

See [implementation plan](plan.md) for phase checks and file scope.
