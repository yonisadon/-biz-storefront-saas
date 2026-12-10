import { timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import {
  runCommunicationRelayWakeups,
  runCommunicationWorker,
  runCommunicationRelay,
} from '../communicationQueue';

type RecoveryDependencies = {
  token?: string;
  runWorker: () => Promise<unknown>;
  runRelayWakeups: () => Promise<unknown>;
  runRelaySweep: () => Promise<unknown>;
};

function tokenMatches(supplied: string, expected?: string): boolean {
  if (!expected) return false;
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createCommunicationRecoveryRoutes(
  dependencies: RecoveryDependencies,
): FastifyPluginAsync {
  return async (app) => {
    const authorize = (authorization?: string): boolean => {
      if (!authorization) return false;
      const match = /^Bearer ([^ ]+)$/.exec(authorization);
      return Boolean(match && tokenMatches(match[1], dependencies.token));
    };

    app.post('/worker', async (request, reply) => {
      if (!authorize(request.headers.authorization)) {
        return reply.code(404).send({ error: 'not_found' });
      }

      const startedAt = new Date().toISOString();
      request.log.info({ task: 'communication_worker', startedAt }, 'Internal communication task started.');
      try {
        const result = await dependencies.runWorker();
        const finishedAt = new Date().toISOString();
        request.log.info({ task: 'communication_worker', startedAt, finishedAt, result }, 'Internal communication task completed.');
        return { ok: true, task: 'worker', startedAt, finishedAt, result };
      } catch (error) {
        const finishedAt = new Date().toISOString();
        const errorCode = String((error as { code?: string })?.code ?? 'communication_worker_failed').slice(0, 128);
        request.log.error({ task: 'communication_worker', startedAt, finishedAt, errorCode }, 'Internal communication task failed.');
        return reply.code(503).send({ ok: false, task: 'worker', startedAt, finishedAt, error: 'task_failed' });
      }
    });

    app.post('/relay-sweep', async (request, reply) => {
      if (!authorize(request.headers.authorization)) {
        return reply.code(404).send({ error: 'not_found' });
      }
      const startedAt = new Date().toISOString();
      request.log.info({ task: 'communication_relay_sweep', startedAt }, 'Internal communication safety sweep started.');
      try {
        const result = await dependencies.runRelaySweep();
        const finishedAt = new Date().toISOString();
        request.log.info({ task: 'communication_relay_sweep', startedAt, finishedAt, result }, 'Internal communication safety sweep completed.');
        return { ok: true, task: 'relay-sweep', startedAt, finishedAt, result };
      } catch (error) {
        const finishedAt = new Date().toISOString();
        const errorCode = String((error as { code?: string })?.code ?? 'communication_relay_sweep_failed').slice(0, 128);
        request.log.error({ task: 'communication_relay_sweep', startedAt, finishedAt, errorCode }, 'Internal communication safety sweep failed.');
        return reply.code(503).send({ ok: false, task: 'relay-sweep', startedAt, finishedAt, error: 'task_failed' });
      }
    });

    app.post('/relay-wakeups', async (request, reply) => {
      if (!authorize(request.headers.authorization)) {
        return reply.code(404).send({ error: 'not_found' });
      }

      const startedAt = new Date().toISOString();
      request.log.info({ task: 'communication_relay_wakeups', startedAt }, 'Internal communication task started.');
      try {
        const result = await dependencies.runRelayWakeups();
        const finishedAt = new Date().toISOString();
        request.log.info({ task: 'communication_relay_wakeups', startedAt, finishedAt, result }, 'Internal communication task completed.');
        return { ok: true, task: 'relay-wakeups', startedAt, finishedAt, result };
      } catch (error) {
        const finishedAt = new Date().toISOString();
        const errorCode = String((error as { code?: string })?.code ?? 'communication_relay_wakeups_failed').slice(0, 128);
        request.log.error({ task: 'communication_relay_wakeups', startedAt, finishedAt, errorCode }, 'Internal communication task failed.');
        return reply.code(503).send({ ok: false, task: 'relay-wakeups', startedAt, finishedAt, error: 'task_failed' });
      }
    });
  };
}

export const communicationRecoveryRoutes = createCommunicationRecoveryRoutes({
  token: process.env.COMMUNICATION_RECOVERY_TOKEN,
  runWorker: runCommunicationWorker,
  runRelayWakeups: runCommunicationRelayWakeups,
  runRelaySweep: runCommunicationRelay,
});
