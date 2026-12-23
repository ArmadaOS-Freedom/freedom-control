from pathlib import Path

from .tweaks import USER_HOME

PLUGIN_FEATURES = Path("/usr/share/armada/plugin-features")


def launch_wrapper_tokens():
    """Only migrate legacy launch options when the image supports the replacement."""
    try:
        features = PLUGIN_FEATURES.read_text(encoding="utf-8").splitlines()
    except (OSError, ValueError):
        return []
    if "launch.wrapper" not in features:
        return []

    try:
        from armada_launch_plugins import declared, launch_option_tokens
    except ImportError:
        return []

    # Include disabled plugins: their old launch-option prefixes also need removing.
    return sorted({token for plugin in declared(USER_HOME) for token in launch_option_tokens(plugin)})
