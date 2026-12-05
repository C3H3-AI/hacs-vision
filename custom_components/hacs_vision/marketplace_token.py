"""镜像下载源下的 GitHub 账号注入。

背景
----
HA 2026.11 起内置 `marketplace` 接管了 HACS。下载源有两个 profile：

- `default`（GitHub 官方）：`uses_github_account=True`
- `hasscn`（国内镜像）：`uses_github_account=False`

`marketplace/base.py` 构造配置时是这样写死判断的::

    token=config_entry.data.get(CONF_TOKEN)
    if profile.uses_github_account
    ...

也就是说选了镜像源，配置里存着的令牌**会被直接丢弃**，所有请求走匿名身份。
GitHub 匿名额度只有 60 次/小时，而一轮更新要遍历几十个已装仓库、
每个仓库数次请求 —— 必然中途失败，报的却是「
GitHub limits how often the Marketplace can reach it without a GitHub connection」，
看起来像是没登录，实际是登录了但被自己丢掉。

这个模块做一件事：在镜像 profile 生效时，把令牌补回 marketplace 的运行时配置上，
让镜像的下载路径也能带上账号（额度变成 5000 次/小时）。

设计取舍
--------
- **默认关闭**。它改的是核心组件的运行时状态，属于侵入性操作；
  国内网络不是问题时不该开着。开关见 `CONF_MIRROR_TOKEN_INJECTION`。
- **只动镜像 profile**。官方 profile 本来就正常带令牌，不碰它。
- **不持久化**。只在内存里改，下一次重启会重新按开关决定；
  不去改写用户配置文件，避免和核心后续版本打架。
- **静默失败**。注入是优化而非必需能力，拿不到配置/令牌时只记一条 debug 日志，
  绝不影响 hacs_vision 自身启动。

配套的体检项（selfcheck 的 `ha_mirror_token`）会检查「开关开着但市场仍显示未连接」，
避免这个能力再次被静默覆盖掉 —— 历史上它就是被集成升级覆盖后无声失效的。
"""
from __future__ import annotations

import logging
from typing import Any

from homeassistant.core import HomeAssistant

from .backend import DOMAIN_MARKETPLACE, legacy_github_token
from .const import CONF_MIRROR_TOKEN_INJECTION

_LOGGER = logging.getLogger(__name__)

# 官方 profile 的 id，见 marketplace/profiles.py
_PROFILE_GITHUB = "default"


def _marketplace_manager(hass: HomeAssistant) -> Any | None:
    """取内置 marketplace 的 manager（挂在配置项的 runtime_data 上）。"""
    for entry in hass.config_entries.async_entries(DOMAIN_MARKETPLACE):
        manager = getattr(entry, "runtime_data", None)
        if manager is not None and getattr(manager, "configuration", None) is not None:
            return manager
    return None


def _current_profile_id(manager: Any) -> str | None:
    """读 marketplace 当前使用的下载源 profile id。"""
    configuration = getattr(manager, "configuration", None)
    profile = getattr(configuration, "profile", None)
    return getattr(profile, "id", None)


async def async_apply_mirror_token(hass: HomeAssistant, settings: dict) -> bool:
    """按设置把 GitHub 令牌注入 marketplace 的镜像下载配置。

    返回 True 表示注入成功（或本就不需要注入），False 表示开关开着但没成功。
    """
    if not settings.get(CONF_MIRROR_TOKEN_INJECTION, False):
        return True

    manager = _marketplace_manager(hass)
    if manager is None:
        _LOGGER.debug("mirror token: marketplace manager unavailable, skip")
        return True

    profile_id = _current_profile_id(manager)
    if profile_id is None:
        _LOGGER.debug("mirror token: cannot read download profile, skip")
        return True

    # 官方源本来就带账号，不需要也不应该改
    if profile_id == _PROFILE_GITHUB:
        _LOGGER.debug("mirror token: profile is %s, nothing to inject", profile_id)
        return True

    configuration = manager.configuration
    existing = getattr(configuration, "token", None)
    if existing:
        _LOGGER.debug("mirror token: token already present on profile %s", profile_id)
        return True

    token = legacy_github_token(hass)
    if not token:
        _LOGGER.warning(
            "mirror token: profile %s is active and the switch is on, "
            "but no GitHub token was found in the marketplace entry",
            profile_id,
        )
        return False

    try:
        # 只改内存里的运行时配置；不写回磁盘
        configuration.token = token
    except Exception as err:  # noqa: BLE001 - 核心对象可能只读，失败也不该拖垮启动
        _LOGGER.warning("mirror token: cannot set token on configuration: %s", err)
        return False

    # 光改 configuration 不够：MarketplaceManager 在 __init__ 里已经用它建好了
    # GitHubAPI 实例（token 为空串 → 匿名）。必须按同样的参数重建一个。
    if not _rebuild_github_api(manager, token):
        return False

    _LOGGER.info(
        "mirror token: injected GitHub account token into marketplace profile %s; "
        "rate limit is now the account's",
        profile_id,
    )
    return True


def _rebuild_github_api(manager: Any, token: str) -> bool:
    """用带令牌的参数重建 marketplace 的 GitHubAPI 客户端。

    构造参数照抄 marketplace/base.py 里 MarketplaceManager.__init__ 的写法，
    任何一项拿不到就放弃（宁可保持匿名，也不要建出一个坏的客户端）。
    """
    try:
        from aiogithubapi import GitHubAPI

        from homeassistant.components.marketplace.const import CLIENT_NAME
    except ImportError as err:
        _LOGGER.debug("mirror token: marketplace internals unavailable: %s", err)
        return False

    session = getattr(manager, "session", None)
    profile = getattr(getattr(manager, "configuration", None), "profile", None)
    api_base = getattr(profile, "api", None)
    if session is None or not api_base:
        _LOGGER.debug("mirror token: manager lacks session/profile api, skip rebuild")
        return False

    try:
        manager.githubapi = GitHubAPI(
            token=token,
            session=session,
            client_name=CLIENT_NAME,
            base_url=api_base,
        )
    except Exception as err:  # noqa: BLE001
        _LOGGER.warning("mirror token: rebuild github client failed: %s", err)
        return False

    return True
