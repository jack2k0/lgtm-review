# Prevent obsolete web files from entering the CLI tarball

On b76f739, an ordinary build after updating the UI left the old hashed JS file beside the new one. On a synthetic reproduction, a hit in the CLI build cache left an extra file in its output. A hit in the web build cache followed by a CLI cache miss copied a stale file from web to CLI. Both paths reached the tarball. Clean builds produced the intended seven entries. Protect the normal build and check paths without deleting any caches or changing the package contents of a clean build.
