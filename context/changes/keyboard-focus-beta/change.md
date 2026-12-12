# Keep keyboard focus while Steps finishes loading

CI run 48973583538, job 150629733183, failed the focus-visible assertion after Escape from a file diff. The trace and a controlled local response show that the return link was replaced between the loading and loaded states. Preserve the active link through the transition.
