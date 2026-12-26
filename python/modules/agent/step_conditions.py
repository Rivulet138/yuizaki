"""Plan dependency, condition, and join-result evaluation."""
from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from .models import StepResultRecord
from .planner import AnyPlanStep


class StepConditionMixin:
    def _order_steps(self, steps: Sequence[AnyPlanStep]) -> list[AnyPlanStep]:
        if not steps:
            return []
        step_map = {step.id: step for step in steps}
        remaining = list(steps)
        resolved: set[str] = set()
        ordered: list[AnyPlanStep] = []

        while remaining:
            progressed = False
            for step in list(remaining):
                deps = [dep for dep in step.depends_on if dep in step_map]
                if all(dep in resolved for dep in deps):
                    ordered.append(step)
                    resolved.add(step.id)
                    remaining.remove(step)
                    progressed = True
            if not progressed:
                ordered.extend(remaining)
                break

        return ordered

    def _condition_matches(self, step: Any, result_map: dict[str, StepResultRecord]) -> bool:
        if not step.condition:
            return True
        predicate = step.condition.to_predicate()
        if predicate is None:
            return False
        matches = self._evaluate_predicate(predicate, result_map)
        return not matches if step.condition.mode == "skip_if" else matches

    def _matched_failure_sources(
        self,
        step: AnyPlanStep,
        result_map: dict[str, StepResultRecord],
    ) -> set[str]:
        condition = step.condition
        if condition is None or condition.mode != "continue_if":
            return set()
        predicate = condition.to_predicate()
        if predicate is None or not self._evaluate_predicate(predicate, result_map):
            return set()

        matched: set[str] = set()

        def visit(node: Any) -> None:
            if isinstance(node, dict):
                op = node.get("op")
                source = node.get("source_step_id")
                children = node.get("children", [])
            else:
                op = getattr(node, "op", None)
                source = getattr(node, "source_step_id", None)
                children = getattr(node, "children", [])
            if op in {"all", "any", "none"}:
                for child in children:
                    visit(child)
                return
            source_id = str(source or "")
            result = result_map.get(source_id)
            if (
                source_id
                and result is not None
                and not self._result_is_completed(result)
                and self._evaluate_predicate(node, result_map)
            ):
                matched.add(source_id)

        visit(predicate)
        return matched

    def _evaluate_predicate(
        self,
        predicate: Any,
        result_map: dict[str, StepResultRecord],
        *,
        default_result: StepResultRecord | None = None,
    ) -> bool:
        if isinstance(predicate, dict):
            op = predicate.get("op")
            source = predicate.get("source_step_id")
            values = predicate.get("values", [])
            children = predicate.get("children", [])
        else:
            op = getattr(predicate, "op", None)
            source = getattr(predicate, "source_step_id", None)
            values = getattr(predicate, "values", [])
            children = getattr(predicate, "children", [])
        if op == "all":
            return all(self._evaluate_predicate(child, result_map, default_result=default_result) for child in children)
        if op == "any":
            return any(self._evaluate_predicate(child, result_map, default_result=default_result) for child in children)
        if op == "none":
            return not any(self._evaluate_predicate(child, result_map, default_result=default_result) for child in children)
        result = result_map.get(str(source)) if source else default_result
        if result is None:
            return False
        allowed = {str(item) for item in values}
        if op == "status_in":
            return result.status in allowed
        if op == "status_not_in":
            return result.status not in allowed
        if op == "content_contains":
            return all(item in self._dependency_text(result) for item in allowed)
        if op == "error_contains":
            return all(item in str(result.error or "") for item in allowed)
        return False

    def _predicate_references_source(self, predicate: Any, source_step_id: str) -> bool:
        if isinstance(predicate, dict):
            source = predicate.get("source_step_id")
            children = predicate.get("children", [])
        else:
            source = getattr(predicate, "source_step_id", None)
            children = getattr(predicate, "children", [])
        if source == source_step_id:
            return True
        return any(self._predicate_references_source(item, source_step_id) for item in children)

    def _has_result_handler(
        self,
        source_step_id: str,
        source_result: StepResultRecord,
        remaining_steps: Sequence[AnyPlanStep],
        result_map: dict[str, StepResultRecord],
    ) -> bool:
        probe_map = dict(result_map)
        probe_map[source_step_id] = source_result
        for candidate in remaining_steps:
            condition = candidate.condition
            if condition is None:
                continue
            predicate = condition.to_predicate()
            if predicate is None or not self._predicate_references_source(predicate, source_step_id):
                continue
            if self._condition_matches(candidate, probe_map):
                return True
        return False

    def _skipped_condition_result(self, step: Any) -> StepResultRecord:
        condition = self._condition_record(step)
        return StepResultRecord(
            step_id=step.id,
            title=step.title,
            kind=step.kind,
            status="skipped",
            description=step.description,
            depends_on=list(step.depends_on),
            condition=condition,
            success=False,
            error="condition_not_met",
            owner_agent_id=step.owner_agent_id,
            owner_agent_role=step.owner_agent_role,
            route_reason=step.route_reason,
        )

    def _blocked_predecessor_result(
        self,
        step: AnyPlanStep,
        predecessor_ids: list[str],
    ) -> StepResultRecord:
        return StepResultRecord(
            step_id=step.id,
            title=step.title,
            kind=step.kind,
            status="skipped",
            description=step.description,
            depends_on=list(step.depends_on),
            condition=self._condition_record(step),
            success=False,
            error="predecessor_not_completed: " + ", ".join(predecessor_ids),
            owner_agent_id=step.owner_agent_id,
            owner_agent_role=step.owner_agent_role,
            route_reason=step.route_reason,
        )

    def _analysis_result(self, step: Any) -> StepResultRecord:
        bounded_input = step.description[:step.max_input_chars]
        return StepResultRecord(
            step_id=step.id,
            title=step.title,
            kind=step.kind,
            status="ok",
            description=bounded_input,
            depends_on=list(step.depends_on),
            success=True,
            content=bounded_input[:step.max_output_chars],
            owner_agent_id=step.owner_agent_id,
            owner_agent_role=step.owner_agent_role,
            route_reason=step.route_reason,
        )

    def _join_result(self, step: Any, result_map: dict[str, StepResultRecord]) -> StepResultRecord:
        dependency_results = [result_map[dep] for dep in step.depends_on if dep in result_map]
        missing_dependencies = [dep for dep in step.depends_on if dep not in result_map]
        completed = [item for item in dependency_results if item.status in self.success_statuses or item.success is True]
        skipped = [item for item in dependency_results if item.status == "skipped"]
        failed = [item for item in dependency_results if item.status == "error" or item.success is False]

        if missing_dependencies:
            status = "skipped"
            success = False
            error = "join_dependencies_missing: " + ", ".join(missing_dependencies)
        elif step.merge_policy == "all_success":
            if dependency_results and len(completed) == len(dependency_results):
                status = "ok"
                success = True
                error = None
            elif failed:
                status = "error"
                success = False
                error = "join_branch_failed"
            else:
                status = "skipped"
                success = False
                error = "not_all_join_branches_completed"
        elif completed:
            status = "ok"
            success = True
            error = None
        elif failed and not skipped:
            status = "error"
            success = False
            error = "all_join_branches_failed"
        else:
            status = "skipped"
            success = False
            error = "no_join_branch_completed"

        content_parts = [
            f"{item.step_id}:{item.status}"
            for item in dependency_results
        ]
        return StepResultRecord(
            step_id=step.id,
            title=step.title,
            kind="join",
            status=status,
            description=step.description,
            depends_on=list(step.depends_on),
            condition=self._condition_record(step),
            success=success,
            content=("; ".join(content_parts)[:step.max_merged_chars] if content_parts else None),
            error=error,
            owner_agent_id=step.owner_agent_id,
            owner_agent_role=step.owner_agent_role,
            route_reason=step.route_reason,
        )
