"""Service manager - manages service lifecycle and dependencies."""

import asyncio
import logging
import time
from collections.abc import Callable
from datetime import UTC, datetime
from enum import Enum
from typing import Any

logger = logging.getLogger(__name__)


class ServiceStatus(Enum):
    """Service status enumeration."""
    STOPPED = "stopped"
    STARTING = "starting"
    RUNNING = "running"
    STOPPING = "stopping"
    ERROR = "error"


class ServiceInfo:
    """Information about a service."""

    def __init__(self, name: str, init_func: Callable[[], Any], cleanup_func: Callable[[], Any] | None = None):
        """Initialize service info.

        Args:
            name: Service name
            init_func: Async function to initialize service
            cleanup_func: Async function to cleanup service
        """
        self.name = name
        self.init_func = init_func
        self.cleanup_func = cleanup_func
        self.status = ServiceStatus.STOPPED
        self.started_at: datetime | None = None
        self.error: str | None = None
        self.startup_ms: float | None = None

    def to_dict(self) -> dict[str, Any]:
        """Convert to dictionary."""
        return {
            "name": self.name,
            "status": self.status.value,
            "started_at": self.started_at.isoformat() if self.started_at else None,
            "error": self.error,
            "startup_ms": round(self.startup_ms, 1) if self.startup_ms is not None else None,
        }


class ServiceManager:
    """Manages service lifecycle."""

    def __init__(self):
        """Initialize service manager."""
        self.services: dict[str, ServiceInfo] = {}
        self.startup_order: list[str] = []
        self.shutdown_order: list[str] = []
        self.dependencies: dict[str, set[str]] = {}

    def register(
        self,
        name: str,
        init_func: Callable[[], Any],
        cleanup_func: Callable[[], Any] | None = None,
        depends_on: list[str] | None = None,
    ) -> None:
        """Register a service.

        Args:
            name: Service name
            init_func: Async initialization function
            cleanup_func: Async cleanup function
            depends_on: List of service names this service depends on
        """
        if name in self.services:
            logger.warning(f"Service {name} already registered, overwriting")
            self.startup_order = [service_name for service_name in self.startup_order if service_name != name]

        service = ServiceInfo(name, init_func, cleanup_func)
        self.services[name] = service
        self.dependencies[name] = set(depends_on or [])

        # Keep registration order for stable logs and shutdown. Startup itself
        # is dependency-aware and runs independent services in parallel waves.
        if depends_on:
            for dep in depends_on:
                if dep not in self.startup_order:
                    self.startup_order.append(dep)
        if name not in self.startup_order:
            self.startup_order.append(name)

        # Reverse for shutdown
        self.shutdown_order = list(reversed(self.startup_order))

        logger.info(f"Registered service: {name}")

    async def start_all(self) -> bool:
        """Start services in dependency waves, running independent services together."""
        logger.info("Starting all services...")
        started_services: list[ServiceInfo] = []
        pending = {name for name in self.startup_order if name in self.services}
        started_names: set[str] = set()
        critical_path_ms = 0.0
        missing_dependencies = sorted({
            dependency
            for name in pending
            for dependency in self.dependencies.get(name, set())
            if dependency not in self.services
        })
        if missing_dependencies:
            logger.error('Service dependency is not registered: %s', missing_dependencies)
            return False

        while pending:
            ready = [
                name for name in self.startup_order
                if name in pending
                and {dep for dep in self.dependencies.get(name, set()) if dep in self.services} <= started_names
            ]
            if not ready:
                logger.error("Service dependency cycle or unresolved dependency: %s", sorted(pending))
                await self._rollback_started(started_services)
                return False

            tasks: list[asyncio.Task[tuple[ServiceInfo, Exception | None]]] = []
            for service_name in ready:
                service = self.services[service_name]
                service.status = ServiceStatus.STARTING
                service.error = None
                tasks.append(asyncio.create_task(self._start_one(service)))

            results = await asyncio.gather(*tasks)
            wave_failed = False
            for service, error in results:
                pending.discard(service.name)
                if error is not None:
                    wave_failed = True
                    service.status = ServiceStatus.ERROR
                    service.error = str(error)
                    logger.error("Failed to start service %s: %s", service.name, error)
                    continue
                started_names.add(service.name)
                started_services.append(service)
                logger.info("Service started: %s (%.1f ms)", service.name, service.startup_ms or 0.0)
                logger.info("✓ Service started: %s", service.name)

            if wave_failed:
                await self._rollback_started(started_services)
                return False
            critical_path_ms += max((service.startup_ms or 0.0 for service, _ in results), default=0.0)

        total_ms = sum(service.startup_ms or 0.0 for service in started_services)
        logger.info("All services started successfully (service_time_ms=%.1f, critical_path_ms=%.1f)", total_ms, critical_path_ms)
        return True

    async def _start_one(self, service: ServiceInfo) -> tuple[ServiceInfo, Exception | None]:
        started = time.perf_counter()
        try:
            await service.init_func()
        except Exception as error:  # noqa: BLE001
            return service, error
        service.startup_ms = (time.perf_counter() - started) * 1000
        service.status = ServiceStatus.RUNNING
        service.started_at = datetime.now(UTC)
        return service, None

    async def _rollback_started(self, started_services: list[ServiceInfo]) -> None:
        for started_service in reversed(started_services):
            if not started_service.cleanup_func:
                continue
            try:
                await started_service.cleanup_func()
                started_service.status = ServiceStatus.STOPPED
            except Exception as cleanup_error:  # noqa: BLE001
                logger.warning("Startup rollback failed for %s: %s", started_service.name, cleanup_error)

    async def stop_all(self) -> None:
        """Stop all running services."""
        logger.info("Stopping all services...")
        for service_name in self.shutdown_order:
            if service_name not in self.services:
                continue

            service = self.services[service_name]
            if service.status != ServiceStatus.RUNNING:
                continue

            try:
                service.status = ServiceStatus.STOPPING
                if service.cleanup_func:
                    await service.cleanup_func()
                service.status = ServiceStatus.STOPPED
                logger.info(f"✓ Service stopped: {service_name}")
            except Exception as e:  # noqa: BLE001
                service.status = ServiceStatus.ERROR
                service.error = str(e)
                logger.error(f"✗ Failed to stop service {service_name}: {e}")

        logger.info("All services stopped")

    def get_status(self, service_name: str | None = None) -> dict[str, Any]:
        """Get service status.

        Args:
            service_name: Specific service name, or None for all services.

        Returns:
            Service status information.
        """
        if service_name:
            if service_name in self.services:
                return self.services[service_name].to_dict()
            return {"error": f"Service {service_name} not found"}

        return {
            name: service.to_dict() for name, service in self.services.items()
        }

    def is_healthy(self) -> bool:
        """Check if all services are healthy.

        Returns:
            True if all services are running, False otherwise.
        """
        return all(
            service.status == ServiceStatus.RUNNING
            for service in self.services.values()
        )
