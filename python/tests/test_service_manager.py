import asyncio

from modules.system.service_manager import ServiceManager, ServiceStatus


def test_start_all_runs_independent_services_in_parallel_waves() -> None:
    asyncio.run(_run_parallel_startup_test())


async def _run_parallel_startup_test() -> None:
    manager = ServiceManager()
    events: list[tuple[str, str]] = []

    async def initialize(name: str, delay: float = 0.01) -> None:
        events.append((name, "start"))
        await asyncio.sleep(delay)
        events.append((name, "done"))

    manager.register("generation_manager", lambda: initialize("generation_manager"))
    manager.register("database", lambda: initialize("database"))
    manager.register("llm", lambda: initialize("llm"), depends_on=["generation_manager"])
    for name in ("tts", "asr", "svc", "ocr"):
        manager.register(name, lambda name=name: initialize(name), depends_on=["database"])

    assert await manager.start_all()

    second_wave_start = next(index for index, event in enumerate(events) if event == ("llm", "start"))
    second_wave = events[second_wave_start:]
    assert [marker for _, marker in second_wave[:5]] == ["start"] * 5
    assert all(service.status is ServiceStatus.RUNNING for service in manager.services.values())


def test_start_all_rejects_unregistered_dependencies() -> None:
    asyncio.run(_run_missing_dependency_test())


async def _run_missing_dependency_test() -> None:
    manager = ServiceManager()
    manager.register('child', lambda: asyncio.sleep(0), depends_on=['missing'])

    assert not await manager.start_all()
    assert manager.get_status('child')['status'] == ServiceStatus.STOPPED.value
