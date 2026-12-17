import type { ActionResult } from 'lib/types/action';
import type { WithActionData } from 'lib/types/WithActionData';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useClueActionsSelector, useClueComponentSelector } from './selectors';

const withActionData = (
  result: ActionResult,
  initialResult: WithActionData<ActionResult>
): WithActionData<ActionResult> => {
  return {
    ...initialResult,
    ...result,
    actionId: initialResult.actionId,
    action: initialResult.action,
    onUpdate: initialResult.onUpdate,
    onComplete: initialResult.onComplete
  };
};

export function useActionResult(
  resultWithData: WithActionData<ActionResult>,
  interval?: number
): WithActionData<ActionResult>;
export function useActionResult(
  resultWithData: WithActionData<ActionResult> | undefined,
  interval?: number
): WithActionData<ActionResult> | undefined;
export function useActionResult(
  resultWithData: WithActionData<ActionResult> | undefined,
  interval = 2000
): WithActionData<ActionResult> | undefined {
  const [polledResult, setPolledResult] = useState<
    { source: WithActionData<ActionResult>; result: ActionResult } | undefined
  >();
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);
  const { t } = useClueComponentSelector(ctx => ctx.i18next);
  const getActionStatus = useClueActionsSelector(ctx => ctx.getActionStatus);

  const taskId = useMemo(() => resultWithData?.task_id, [resultWithData?.task_id]);

  const actionId = useMemo(() => resultWithData?.actionId, [resultWithData?.actionId]);

  useEffect(() => {
    const initialResult = resultWithData;
    if (initialResult?.outcome !== 'pending' || !taskId || actionId === undefined) {
      return;
    }

    let cancelled = false;
    const poll = async () => {
      const res = await getActionStatus(actionId, taskId);

      if (cancelled) {
        return;
      }

      let _result: ActionResult;
      if (!res) {
        _result = { outcome: 'failure', summary: t('error.unexpected'), done: true };
      } else if (res.outcome === 'success' || res.outcome === 'failure') {
        _result = { ...res, done: true };
      } else {
        _result = res;
      }

      setPolledResult({ source: initialResult, result: _result });
      const resultWithActionData = withActionData(_result, initialResult);

      initialResult.onUpdate?.(resultWithActionData);
      if (_result.done) {
        initialResult.onComplete?.(resultWithActionData);
      } else {
        timeoutRef.current = setTimeout(poll, interval);
      }
    };

    poll();

    return () => {
      cancelled = true;
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, [actionId, getActionStatus, interval, resultWithData, resultWithData?.outcome, t, taskId]);

  return useMemo(() => {
    if (!resultWithData) return undefined;

    const result = polledResult?.source === resultWithData ? polledResult.result : resultWithData;
    return withActionData(result, resultWithData);
  }, [resultWithData, polledResult]);
}
