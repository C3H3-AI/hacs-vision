"""HACS Vision 常量平台。"""
from homeassistant.const import Platform

DOMAIN = "hacs_vision"
DOMAIN_HACS = "hacs"
URL_PATH = "hacs-vision"
VERSION = "7.1.4"

PANEL_TITLE = "HACS Vision"
PANEL_ICON = "hacs:hacs"

STORAGE_PATHS = {
    "repositories": ".storage/hacs.repositories",
    "data": ".storage/hacs.data",
    "config": ".storage/hacs.hacs",
    "install_times": ".storage/hacs_vision_install_times.json",
    "favorites": ".storage/hacs_vision_favorites.json",
    "custom_repos": ".storage/hacs_vision_custom_repos.json",
    "settings": ".storage/hacs_vision_settings.json",
    "github_token": ".storage/hacs_vision_github_token.json",
    "ignored_versions": ".storage/hacs_vision_ignored_versions.json",
    "history": ".storage/hacs_vision_update_history.json",
}

API_BASE = "/api/hacs_vision"

# ── 安装快照 ──
# 快照必须放在 custom_components/ 之外：快照目录名（含点号）一旦留在
# custom_components/ 内，HA 会把它当成集成模块名去 import，残留一次就会让
# 对应集成的 config flow 加载失败（前端报 Invalid handler specified）。
SNAPSHOT_DIR = ".storage/hacs_vision_snapshots"
SNAPSHOT_SUFFIX = ".hacs_vision_bak"

CONF_UPDATE_INTERVAL = "update_interval"
DEFAULT_UPDATE_INTERVAL = 3600

# ── 自动更新设置 ──
# ── 镜像源账号注入 ──
# 第三方中转 profile（如 hasscn）在核心 marketplace 里 `uses_github_account=False`，
# 于是配置项里明明存着 GitHub 令牌也会被丢弃，所有请求退化为匿名额度
# （每小时 60 次，遍历几十个已装仓库时必然被限流）。
# 打开此开关后，本集成在启动时把令牌注入 marketplace 的运行时配置，
# 让镜像下载路径同样享有账号额度。
CONF_MIRROR_TOKEN_INJECTION = "mirror_token_injection"
DEFAULT_MIRROR_TOKEN_INJECTION = False

CONF_AUTO_UPDATE_ENABLED = "auto_update_enabled"
CONF_AUTO_UPDATE_REPOS = "auto_update_repos"
CONF_AUTO_UPDATE_INTERVAL = "auto_update_interval"
CONF_AUTO_UPDATE_NOTIFY = "auto_update_notify"
CONF_AUTO_UPDATE_RESTART_TIME = "auto_update_restart_time"

DEFAULT_AUTO_UPDATE_ENABLED = False
DEFAULT_AUTO_UPDATE_REPOS = []
DEFAULT_AUTO_UPDATE_INTERVAL = 21600  # 6 hours
DEFAULT_AUTO_UPDATE_NOTIFY = True
DEFAULT_AUTO_UPDATE_RESTART_TIME = ""

PLATFORMS: list[Platform] = []

# ── GitHub API 基础地址 ──
GITHUB_API_BASE = "https://api.github.com"
GITHUB_COM_BASE = "https://github.com"
GITHUB_LOGIN_BASE = "https://github.com/login"
HA_LOCALHOST_FALLBACK = "http://localhost:8123"

# ── 仓库操作可用的 HACS 分类 ──
VALID_HACS_CATEGORIES = {"integration", "plugin", "python_script", "theme", "appdaemon", "netdaemon", "template"}

# ── 默认仓库 ──
AUTO_STAR_REPO = "C3H3-AI/hacs-vision"