"""HACS Vision 集成主模块。"""
from __future__ import annotations

import json
import logging
import os

from aiohttp import ClientTimeout

from homeassistant.components import panel_custom, persistent_notification
from homeassistant.components.frontend import (
    add_extra_js_url,
    async_remove_panel,
    remove_extra_js_url,
)
from homeassistant.components.websocket_api import (
    ActiveConnection,
    async_register_command,
    async_response,
    websocket_command,
)
from homeassistant.config_entries import (
    SIGNAL_CONFIG_ENTRY_CHANGED,
    ConfigEntry,
    ConfigEntryChange,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers import aiohttp_client, config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.typing import ConfigType

from .api import HACSEnhancedAPI, HACSEnhancedStaticView, HACSBrandIconView
from .auto_update import AutoUpdateManager
from .backend import legacy_github_token
from .backup import BackupManager
from .const import DOMAIN, PANEL_TITLE, PANEL_ICON, URL_PATH, VERSION
from .dependency_checker import DependencyChecker
from .hacs_data import HACSData
from .hacs_operator import HACSOperator, async_purge_legacy_snapshots
from .marketplace_token import async_apply_mirror_token
from .runtime import VisionConfigEntry, VisionRuntime
from .services import register_services

FRONTEND_DIR = os.path.join(os.path.dirname(__file__), "frontend")
BUILD_JSON_PATH = os.path.join(FRONTEND_DIR, "build.json")

_LOGGER = logging.getLogger(__name__)
# 视图只注册一次：aiohttp 路由在 register_view 时绑定实例，重载无法换绑，
# 故重载时把新的运行时组件绑回既有实例（HACSEnhancedAPI.bind）。
_VIEW_INSTANCES: dict[type, object] = {}

def _read_file(path: str) -> str:
    """同步读取文件——须经 executor 调用。"""
    with open(path, encoding="utf-8") as fh:
        return fh.read()

async def _read_build_hash(hass: HomeAssistant) -> str:
    """读取前端构建哈希（frontend/build.json），用于面板 URL 的缓存破坏。"""
    try:
        content = await hass.async_add_executor_job(_read_file, BUILD_JSON_PATH)
        return json.loads(content).get("hash") or VERSION
    except (OSError, ValueError):
        return VERSION

CONFIG_SCHEMA = cv.removed(DOMAIN, raise_if_present=True)

async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """集成入口：注册服务（早于配置项，便于自动化编辑/校验）。"""
    register_services(hass)
    await _async_clean_legacy_snapshots(hass)
    return True

async def _async_clean_legacy_snapshots(hass: HomeAssistant) -> None:
    """启动兜底：把 custom_components/ 下遗留的旧版安装快照搬走并提示用户。

    v7.0.2 及以前快照直接落在 custom_components/ 内，残留时会让对应集成的
    config flow 加载失败（前端报 Invalid handler specified）。
    """
    try:
        moved = await async_purge_legacy_snapshots(hass)
    except Exception as exc:  # noqa: BLE001
        _LOGGER.warning("Legacy install snapshot sweep failed: %s", exc)
        return
    if not moved:
        return
    _LOGGER.warning(
        "Moved %d legacy install snapshot(s) out of custom_components: %s",
        len(moved), ", ".join(moved),
    )
    persistent_notification.async_create(
        hass,
        "Found legacy HACS Vision install snapshots inside `custom_components/` "
        "and moved them out. Left in place they make the matching integration "
        "unloadable (\"Invalid handler specified\").\n\n"
        "在 `custom_components/` 中发现 HACS Vision 旧版安装快照残留，已移出该目录。"
        "残留会导致对应集成无法加载配置向导（Invalid handler specified）。\n\n- "
        + "\n- ".join(moved),
        title="HACS Vision: legacy install snapshots moved",
        notification_id=f"{DOMAIN}_legacy_snapshots",
    )

async def async_setup_entry(hass: HomeAssistant, entry: VisionConfigEntry) -> bool:
    """从配置项安装 HACS Vision。"""
    # N3：跨所有组件共享单个 HACSData 实例
    shared_data = HACSData(hass)
    operator = HACSOperator(hass, shared_data=shared_data)
    backup = BackupManager(hass, shared_data=shared_data, operator=operator)
    checker = DependencyChecker(hass, shared_data=shared_data)

    # 幂等注册：重加载时复用已注册实例，避免 aiohttp 重复路由抛出 ValueError
    static_view = _VIEW_INSTANCES.get(HACSEnhancedStaticView)
    if static_view is None:
        static_view = HACSEnhancedStaticView(hass)
        hass.http.register_view(static_view)
        _VIEW_INSTANCES[HACSEnhancedStaticView] = static_view

    api_view = _VIEW_INSTANCES.get(HACSEnhancedAPI)
    if api_view is None:
        api_view = HACSEnhancedAPI(hass, data=shared_data, operator=operator, backup=backup, checker=checker)
        hass.http.register_view(api_view)
        _VIEW_INSTANCES[HACSEnhancedAPI] = api_view
    else:
        # 路由仍指向首个实例，把新运行时组件绑过去，HTTP 与 WS 才共用同一份状态
        api_view.bind(hass, data=shared_data, operator=operator, backup=backup, checker=checker)

    brand_view = _VIEW_INSTANCES.get(HACSBrandIconView)
    if brand_view is None:
        brand_view = HACSBrandIconView(hass)
        hass.http.register_view(brand_view)
        _VIEW_INSTANCES[HACSBrandIconView] = brand_view
    cache_key = await _read_build_hash(hass)
    await _register_panel(hass, cache_key)

    # 若设置开启则自动隐藏原 HACS 侧边栏
    try:
        hacs_settings = await shared_data.get_settings()
        if hacs_settings.get("hide_hacs_panel"):
            async_remove_panel(hass, "hacs", warn_if_unknown=False)
            _LOGGER.info("Auto-hid HACS sidebar from settings")
    except Exception as exc:
        _LOGGER.debug("HACS panel auto-hide skipped: %s", exc)

    # 镜像下载源下补回 GitHub 账号令牌（默认关闭，见 const.CONF_MIRROR_TOKEN_INJECTION）
    try:
        settings_for_token = await shared_data.get_settings()
        await async_apply_mirror_token(hass, settings_for_token)
    except Exception as exc:
        _LOGGER.debug("Mirror token injection skipped: %s", exc)

    # 将侧边栏角标 JS 注册为全局 Lovelace 资源
    try:
        _register_sidebar_badge(hass, cache_key)
    except Exception as exc:
        _LOGGER.warning("Sidebar badge registration failed: %s", exc)

    # 构建运行时容器并注册 WebSocket 处理器
    runtime = VisionRuntime(
        hass,
        shared_data=shared_data,
        operator=operator,
        backup=backup,
        checker=checker,
        api_view=api_view,
    )
    await _register_ws_handler(hass, runtime)

    # 创建并启动 AutoUpdateManager
    auto_update = AutoUpdateManager(hass, operator=operator, data=shared_data)
    runtime.auto_update = auto_update
    await auto_update.start()

    # 预热配置项缓存，变更时实时重建
    try:
        await shared_data.get_config_entries_map()

        async def _rebuild_cache(
            change: ConfigEntryChange, entry: ConfigEntry
        ) -> None:
            """任何配置项变更时立即重建缓存。"""
            try:
                await shared_data.get_config_entries_map(force_refresh=True)
            except Exception as exc:
                _LOGGER.warning("Config cache rebuild error: %s", exc)

        unsub = async_dispatcher_connect(
            hass, SIGNAL_CONFIG_ENTRY_CHANGED, _rebuild_cache
        )
        runtime.listeners = [unsub]
    except Exception as exc:
        _LOGGER.warning("Config entries cache init error: %s", exc)

    # 首次运行从 HACS 自动导入令牌
    _bg_task = hass.async_create_task(_auto_import_token(hass, shared_data))
    runtime.bg_tasks.add(_bg_task)
    _bg_task.add_done_callback(runtime.bg_tasks.discard)

    entry.runtime_data = runtime
    return True

async def _auto_import_token(hass: HomeAssistant, shared_data) -> None:
    """首次启动时，若 Vision 无令牌则尝试从前身集成（HACS / marketplace）导入。"""
    try:
        current = await shared_data.read_storage("github_token")
        if current and isinstance(current, dict) and current.get("token"):
            return  # 已有令牌，跳过
        # 尝试获取前身集成的令牌
        token = legacy_github_token(hass)
        if token:
            # 校验并保存
            session = aiohttp_client.async_get_clientsession(hass)
            headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github.v3+json"}
            async with session.get(
                "https://api.github.com/user",
                headers=headers,
                timeout=ClientTimeout(total=10),
            ) as resp:
                if resp.status == 200:
                    user = await resp.json()
                    login = user.get("login", "?")
                    await shared_data.write_storage("github_token", {"token": token, "user": login})
                    _LOGGER.info("Auto-imported GitHub token from HACS/Marketplace (user: %s)", login)
    except Exception as e:
        _LOGGER.debug("Auto-import token skipped: %s", e)

async def _register_panel(hass: HomeAssistant, cache_key: str) -> None:
    """将 HACS Vision 注册为前端面板。"""

    for path in (URL_PATH,):
        try:
            async_remove_panel(hass, path, warn_if_unknown=False)
        except Exception:
            pass

    await panel_custom.async_register_panel(
        hass=hass,
        frontend_url_path=URL_PATH,
        webcomponent_name="hacs-vision-panel",
        sidebar_title=PANEL_TITLE,
        sidebar_icon=PANEL_ICON,
        module_url=f"/api/hacs_vision/static/panel.js?v={cache_key}",
        embed_iframe=False,
        require_admin=True,
        config={},
    )
    _LOGGER.debug("Registered panel: %s (panel_custom embed_iframe=False)", URL_PATH)

def _register_sidebar_badge(hass: HomeAssistant, cache_key: str) -> None:
    """注册 sidebar-badge.js——注入到每个 HA 页面。 """

    static_url = f"/api/hacs_vision/static/sidebar-badge.js?v={cache_key}"

    # 重加载时先移除旧的同 URL 资源，避免同一角标 JS 被重复注入执行两遍
    try:
        remove_extra_js_url(hass, static_url)
    except Exception:
        pass
    try:
        add_extra_js_url(hass, static_url)
        _LOGGER.info("Sidebar badge registered via frontend.add_extra_js_url")
    except Exception as exc:
        _LOGGER.debug("Sidebar badge skipped (non-critical): %s", exc)

async def _register_ws_handler(hass: HomeAssistant, runtime: VisionRuntime) -> None:
    """注册侧边栏角标获取更新数的 WebSocket 命令。"""

    @websocket_command({"type": "hacs_vision/updates"})
    @async_response
    async def ws_get_updates(
        hass: HomeAssistant, connection: ActiveConnection, msg: dict
    ) -> None:
        """通过 WebSocket 返回更新列表（已鉴权）。"""
        api = runtime.api
        if not api:
            connection.send_result(msg["id"], {"updates": []})
            return
        if not api.operator.available:
            connection.send_result(msg["id"], {"updates": []})
            return
        try:
            updates = await api.operator.get_updates_from_ha_entities()
            if not updates:
                hacs_updates = await api.operator.get_available_updates()
                if hacs_updates:
                    skipped_or_pending = set()
                    for state in hass.states.async_all():
                        if not state.entity_id.startswith("update."):
                            continue
                        ru = (state.attributes.get("release_url", "") or "")
                        if "github.com" not in ru.lower():
                            continue
                        path = ru.replace("https://github.com/", "").replace("http://github.com/", "")
                        parts = path.split("/")
                        if len(parts) < 2:
                            continue
                        fn = f"{parts[0]}/{parts[1]}"
                        if state.state != "on":
                            skipped_or_pending.add(fn)
                    updates = [u for u in hacs_updates if (u.get("full_name") or "") not in skipped_or_pending]
            connection.send_result(msg["id"], {"updates": updates})
        except Exception as exc:
            _LOGGER.warning("WS updates error: %s", exc)
            connection.send_result(msg["id"], {"updates": []})

    async_register_command(hass, ws_get_updates)
    _LOGGER.debug("Registered WS handler: hacs_vision/updates")

async def async_unload_entry(hass: HomeAssistant, entry: VisionConfigEntry) -> bool:
    """卸载 HACS Vision——通过运行时容器集中清理。"""
    await entry.runtime_data.shutdown()
    return True