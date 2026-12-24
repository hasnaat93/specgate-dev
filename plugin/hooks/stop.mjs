// Stop hook. OWNER: hooks worker. Contract (AC-9): run stopCheck on the workspace. If it fails and the hook input has
// stop_hook_active !== true, print { decision: 'block', reason: <gaps> } once; otherwise print nothing and exit 0.
// A crash must not trap the agent in a loop: on internal error, allow (print nothing).
