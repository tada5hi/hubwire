import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { FakeClock, MemoryScheduleLock, drain } from '@hubwire/test';
import { defineScheduledComponent, systemClock } from '../../src';
import { UnrefClock } from './fakes/unref-clock';

const wait = (ms: number) => new Promise((resolve) => {
    setTimeout(resolve, ms);
});

// the timers that hold the event loop open (an unref'd one is not listed)
const refTimers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;

describe('src/component/scheduled', () => {
    it('should never reject start() when the first pass fails, and report it to onError', async () => {
        const errors: unknown[] = [];
        const failure = new Error('x');
        const c = defineScheduledComponent({
            schedule: '0 0 1 1 *',
            hooks: {
                onError: (error) => {
                    errors.push(error);
                },
            },
            run: async () => {
                throw failure;
            },
        });

        await expect(c.start()).resolves.toBeUndefined();
        expect(c.status().lastSuccessAt).toBeUndefined();
        expect(c.status().runningSince).toBeUndefined();
        expect(errors).toEqual([failure]);
        await c.stop();
    });

    it('should still resolve start() when onError throws', async () => {
        const c = defineScheduledComponent({
            schedule: '0 0 1 1 *',
            hooks: {
                onError: () => {
                    throw new Error('hook');
                },
            },
            run: async () => {
                throw new Error('x');
            },
        });

        await expect(c.start()).resolves.toBeUndefined();
        await c.stop();
    });

    it('should not schedule when stopped during the first pass', async () => {
        const firstPass = Promise.withResolvers<void>();
        let passes = 0;
        const c = defineScheduledComponent({
            schedule: '* * * * * *', // every second
            run: () => {
                passes++;

                return passes === 1 ? firstPass.promise : Promise.resolve();
            },
        });
        const started = c.start();

        expect(c.status().runningSince).toBeTypeOf('number');
        await c.stop();
        firstPass.resolve();
        await started;
        await wait(1500);
        expect(passes).toBe(1);
    });

    it('should not overlap passes when start() is called twice during the first pass', async () => {
        const gate = Promise.withResolvers<void>();
        let running = 0;
        let maxRunning = 0;
        let passes = 0;
        const c = defineScheduledComponent({
            schedule: '0 0 1 1 *',
            run: async () => {
                passes++;
                running++;
                maxRunning = Math.max(maxRunning, running);
                await gate.promise;
                running--;
            },
        });

        const started = Promise.all([c.start(), c.start()]);

        gate.resolve();
        await started;

        expect(passes).toBe(1);
        expect(maxRunning).toBe(1);
        await c.stop();
    });

    it('should record a successful pass', async () => {
        const c = defineScheduledComponent({ schedule: '0 0 1 1 *', run: async () => {} });

        await c.start();
        expect(c.status().lastSuccessAt).toBeTypeOf('number');
        await c.stop();
    });

    it('should run on schedule until stopped, skipping the first pass when asked', async () => {
        let passes = 0;
        const c = defineScheduledComponent({
            schedule: '* * * * * *',
            runOnStart: false,
            run: async () => {
                passes++;
            },
        });

        await c.start();
        expect(passes).toBe(0);
        await wait(1100);
        await c.stop();

        const seen = passes;

        expect(seen).toBeGreaterThanOrEqual(1);
        await wait(1100);
        expect(passes).toBe(seen);
    });
    it('should reject an invalid cron expression at definition, before any pass', () => {
        let passes = 0;

        expect(() => defineScheduledComponent({
            schedule: 'nope',
            run: async () => {
                passes++;
            },
        }))
            .toThrow('nope');
        expect(passes).toBe(0);
    });

    it('should let settled() wait for the first pass in flight after stop()', async () => {
        const gate = Promise.withResolvers<void>();
        let done = false;
        const c = defineScheduledComponent({
            schedule: '0 0 1 1 *',
            run: async () => {
                await gate.promise; done = true;
            },
        });
        const started = c.start();

        await c.stop();

        const settled = c.settled().then(() => done);

        gate.resolve();
        await expect(settled).resolves.toBe(true);
        await started;
    });

    it('should let settled() wait for a later tick\'s pass in flight', async () => {
        const entered = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        let done = false;
        const c = defineScheduledComponent({
            schedule: '* * * * * *',
            runOnStart: false,
            run: async () => {
                entered.resolve();
                await gate.promise;
                done = true;
            },
        });

        await c.start();
        await entered.promise;
        await c.stop();

        const settled = c.settled().then(() => done);

        gate.resolve();
        await expect(settled).resolves.toBe(true);
    });

    it('should resolve settled() at once when no pass is running', async () => {
        const c = defineScheduledComponent({
            schedule: '0 0 1 1 *',
            runOnStart: false,
            run: async () => {},
        });

        await c.settled();
        await c.start();
        await c.settled();
        await c.stop();
        await c.settled();
    });

    it('should settle a pass that stops its own component', async () => {
        const c = defineScheduledComponent({
            schedule: '0 0 1 1 *',
            run: async () => {
                await c.stop();
            },
        });

        void c.start();
        await c.settled();
        expect(c.status().runningSince).toBeUndefined();
        expect(c.status().lastSuccessAt).toBeTypeOf('number');
    });

    describe('with fake timers', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        it('should settle and stay unscheduled when a pass stops its own component', async () => {
            vi.useFakeTimers({ now: new Date('2026-01-15T10:00:00.000Z') });

            const baseline = vi.getTimerCount();
            const awaited = defineScheduledComponent({
                schedule: '0 0 1 1 *',
                run: async () => {
                    await Promise.resolve();
                    await awaited.stop();
                },
            });
            const fired = defineScheduledComponent({
                schedule: '0 0 1 1 *',
                run: async () => {
                    void fired.stop();
                },
            });

            await awaited.start();
            await fired.start();

            expect(vi.getTimerCount()).toBe(baseline);
        });

        it('should not leave a timer behind after stop', async () => {
            vi.useFakeTimers({ now: new Date('2026-01-15T10:00:00.000Z') });

            const baseline = vi.getTimerCount();
            const c = defineScheduledComponent({ schedule: '0 0 1 1 *', run: async () => {} });

            await c.start();
            expect(vi.getTimerCount()).toBe(baseline + 1);
            await c.stop();
            await c.start();
            await c.stop();
            expect(vi.getTimerCount()).toBe(baseline);
        });

        it('should pass the start time as scheduledAt to the start pass', async () => {
            vi.useFakeTimers({ now: new Date('2026-01-15T10:00:00.250Z') });

            const seen: string[] = [];
            const c = defineScheduledComponent({
                schedule: '0 0 1 1 *',
                run: async ({ scheduledAt }) => {
                    seen.push(scheduledAt.toISOString());
                },
            });

            await c.start();
            await c.stop();
            expect(seen).toEqual(['2026-01-15T10:00:00.250Z']);
        });

        it('should pass each tick\'s planned fire time as scheduledAt', async () => {
            vi.useFakeTimers({ now: new Date('2026-01-15T10:00:00.500Z') });

            const seen: string[] = [];
            const c = defineScheduledComponent({
                schedule: '* * * * * *',
                runOnStart: false,
                run: async ({ scheduledAt }) => {
                    seen.push(scheduledAt.toISOString());
                },
            });

            await c.start();
            await vi.advanceTimersByTimeAsync(3000);
            await c.stop();
            expect(seen).toEqual([
                '2026-01-15T10:00:01.000Z',
                '2026-01-15T10:00:02.000Z',
                '2026-01-15T10:00:03.000Z',
            ]);
        });

        it('should pass the planned slot when the timer fires late', async () => {
            vi.useFakeTimers({ now: new Date('2026-01-15T10:00:00.500Z') });

            const seen: string[] = [];
            const c = defineScheduledComponent({
                schedule: '* * * * * *',
                runOnStart: false,
                run: async ({ scheduledAt }) => {
                    seen.push(`${scheduledAt.toISOString()}@${new Date().toISOString()}`);
                },
            });

            await c.start();
            await vi.advanceTimersByTimeAsync(400);
            // the clock moves, the timer keeps its delay: it fires at 10:00:01.003
            vi.setSystemTime(Date.now() + 3);
            await vi.advanceTimersByTimeAsync(100);
            await c.stop();
            expect(seen).toEqual(['2026-01-15T10:00:01.000Z@2026-01-15T10:00:01.003Z']);
        });

        it('should wait for a slot further away than one timer can', async () => {
            vi.useFakeTimers({ now: new Date('2026-01-15T10:00:00.000Z') });

            const seen: string[] = [];
            const c = defineScheduledComponent({
                schedule: '0 0 1 3 *', // 1 March, ~45 days: above setTimeout's 2^31-1 ms
                timezone: 'UTC',
                runOnStart: false,
                run: async ({ scheduledAt }) => {
                    seen.push(scheduledAt.toISOString());
                },
            });

            await c.start();
            // one uncapped timer would be clamped to 1 ms and fire now
            await vi.advanceTimersByTimeAsync(1000);
            expect(seen).toEqual([]);
            // jump to just before the slot instead of walking 45 days of capped waits
            vi.setSystemTime(new Date('2026-03-01T00:00:00Z').getTime() - 1000);
            await vi.advanceTimersByTimeAsync(30_001);
            await c.stop();
            expect(seen).toEqual(['2026-03-01T00:00:00.000Z']);
        });

        describe('lock', () => {
            const NOW = new Date('2026-01-15T10:00:00.500Z');

            it('should run each tick once across components sharing a lock', async () => {
                vi.useFakeTimers({ now: NOW });

                const lock = new MemoryScheduleLock();
                const seen: string[] = [];
                const define = () => defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock,
                    run: async ({ scheduledAt }) => {
                        seen.push(scheduledAt.toISOString());
                    },
                });
                const a = define();
                const b = define();

                await a.start();
                await b.start();
                await vi.advanceTimersByTimeAsync(3000);
                await a.stop();
                await b.stop();
                expect(seen).toEqual([
                    '2026-01-15T10:00:01.000Z',
                    '2026-01-15T10:00:02.000Z',
                    '2026-01-15T10:00:03.000Z',
                ]);
                expect(lock.acquired).toEqual([
                    { key: 'cleanup:2026-01-15T10:00:01.000Z', ttlMs: 60_000 },
                    { key: 'cleanup:2026-01-15T10:00:02.000Z', ttlMs: 60_000 },
                    { key: 'cleanup:2026-01-15T10:00:03.000Z', ttlMs: 60_000 },
                ]);
            });

            it('should not run a start pass by default when a lock is set', async () => {
                vi.useFakeTimers({ now: NOW });

                const lock = new MemoryScheduleLock();
                let passes = 0;
                const c = defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock,
                    run: async () => {
                        passes++;
                    },
                });

                await c.start();
                await c.stop();
                expect(passes).toBe(0);
                expect(lock.acquired).toEqual([]);
            });

            it('should run an explicit start pass without the lock', async () => {
                vi.useFakeTimers({ now: NOW });

                const lock = new MemoryScheduleLock();
                const seen: string[] = [];
                const c = defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock,
                    runOnStart: true,
                    run: async ({ scheduledAt }) => {
                        seen.push(scheduledAt.toISOString());
                    },
                });

                await c.start();
                await c.stop();
                expect(seen).toEqual(['2026-01-15T10:00:00.500Z']);
                expect(lock.acquired).toEqual([]);
            });

            it('should skip a tick another holder owns and report it to onSkip', async () => {
                vi.useFakeTimers({ now: NOW });

                const lock = new MemoryScheduleLock();

                await lock.acquire('cleanup:2026-01-15T10:00:01.000Z', 60_000);

                const skipped: string[] = [];
                let passes = 0;
                const c = defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock,
                    hooks: {
                        onSkip: (at, context) => {
                            skipped.push(`${at.toISOString()} ${context.scheduledAt.toISOString()} ${context.name} ${context.reason}`);
                        },
                    },
                    run: async () => {
                        passes++;
                    },
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(1000);
                await c.stop();
                expect(passes).toBe(0);
                expect(skipped).toEqual(['2026-01-15T10:00:01.000Z 2026-01-15T10:00:01.000Z cleanup locked']);
                expect(c.status().lastSuccessAt).toBeUndefined();
            });

            it('should skip a tick that fires lockTtlMs or more late and report it to onSkip', async () => {
                vi.useFakeTimers({ now: NOW });

                const lock = new MemoryScheduleLock();

                // another replica ran the tick on time; its key expires after 60 s
                await lock.acquire('cleanup:2026-01-15T10:00:01.000Z', 60_000);

                const skipped: string[] = [];
                const seen: string[] = [];
                const c = defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock,
                    hooks: {
                        onSkip: (at, context) => {
                            skipped.push(`${at.toISOString()} ${context.scheduledAt.toISOString()} ${context.name} ${context.reason}`);
                        },
                    },
                    run: async ({ scheduledAt }) => {
                        seen.push(scheduledAt.toISOString());
                    },
                });

                await c.start();
                // the process stalls for 61 s before the :01 timer fires
                vi.setSystemTime(Date.now() + 61_000);
                await vi.advanceTimersByTimeAsync(500);
                expect(seen).toEqual([]);
                expect(skipped).toEqual(['2026-01-15T10:00:01.000Z 2026-01-15T10:00:01.000Z cleanup late']);
                expect(lock.acquired).toHaveLength(1);
                // the next tick runs as usual
                await vi.advanceTimersByTimeAsync(1000);
                await c.stop();
                expect(seen).toEqual(['2026-01-15T10:01:03.000Z']);
            });

            it('should fail closed when acquire rejects, report onError and retry next tick', async () => {
                vi.useFakeTimers({ now: NOW });

                const lock = new MemoryScheduleLock();
                const failure = new Error('down');

                lock.acquireError = failure;

                const errors: unknown[] = [];
                const seen: string[] = [];
                const c = defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock,
                    hooks: {
                        onError: (error) => {
                            errors.push(error);
                        },
                    },
                    run: async ({ scheduledAt }) => {
                        seen.push(scheduledAt.toISOString());
                    },
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(1000);
                expect(seen).toEqual([]);
                expect(errors).toEqual([failure]);
                lock.acquireError = undefined;
                await vi.advanceTimersByTimeAsync(1000);
                await c.stop();
                expect(seen).toEqual(['2026-01-15T10:00:02.000Z']);
            });

            it('should not release a tick after its pass', async () => {
                vi.useFakeTimers({ now: NOW });

                const lock = new MemoryScheduleLock();
                let passes = 0;
                const c = defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock,
                    run: async () => {
                        passes++;
                    },
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(1000);
                await c.stop();
                await c.settled();
                expect(passes).toBe(1);
                await expect(lock.acquire('cleanup:2026-01-15T10:00:01.000Z', 60_000)).resolves.toBe(false);
            });

            it('should use lockTtlMs for the key', async () => {
                vi.useFakeTimers({ now: NOW });

                const lock = new MemoryScheduleLock();
                const c = defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock,
                    lockTtlMs: 5000,
                    run: async () => {},
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(1000);
                await c.stop();
                expect(lock.acquired).toEqual([{ key: 'cleanup:2026-01-15T10:00:01.000Z', ttlMs: 5000 }]);
            });

            it('should ignore a throwing onSkip', async () => {
                vi.useFakeTimers({ now: NOW });

                const lock = new MemoryScheduleLock();

                await lock.acquire('cleanup:2026-01-15T10:00:01.000Z', 60_000);

                const seen: string[] = [];
                const c = defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock,
                    hooks: {
                        onSkip: () => {
                            throw new Error('hook');
                        },
                    },
                    run: async ({ scheduledAt }) => {
                        seen.push(scheduledAt.toISOString());
                    },
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(2000);
                await c.stop();
                expect(seen).toEqual(['2026-01-15T10:00:02.000Z']);
            });

            it('should ignore a throwing onError when acquire rejects', async () => {
                vi.useFakeTimers({ now: NOW });

                const lock = new MemoryScheduleLock();

                lock.acquireError = new Error('down');

                const seen: string[] = [];
                const c = defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock,
                    hooks: {
                        onError: () => {
                            throw new Error('hook');
                        },
                    },
                    run: async ({ scheduledAt }) => {
                        seen.push(scheduledAt.toISOString());
                    },
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(1000);
                expect(seen).toEqual([]);
                lock.acquireError = undefined;
                await vi.advanceTimersByTimeAsync(1000);
                await c.stop();
                expect(seen).toEqual(['2026-01-15T10:00:02.000Z']);
            });

            it('should let settled() wait for an acquire in flight', async () => {
                vi.useFakeTimers({ now: NOW });

                const gate = Promise.withResolvers<boolean>();
                let done = false;
                const c = defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock: { acquire: () => gate.promise },
                    run: async () => {
                        done = true;
                    },
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(1000); // the tick at :01 is now inside acquire()
                await c.stop();

                const settled = c.settled().then(() => done);

                gate.resolve(true);
                // a stop() during acquire does not cancel the pass, like a pass in flight
                await expect(settled).resolves.toBe(true);
            });
        });

        describe('timezone', () => {
            const collect = (seen: string[]) => async ({ scheduledAt }: { scheduledAt: Date }) => {
                seen.push(scheduledAt.toISOString());
            };

            it('should fire in the given timezone', async () => {
                vi.useFakeTimers({ now: new Date('2026-01-14T16:59:59.500Z') });

                const seen: string[] = [];
                const c = defineScheduledComponent({
                    schedule: '0 2 * * *',
                    timezone: 'Asia/Tokyo', // UTC+9, no DST: 02:00 JST is 17:00Z the day before
                    runOnStart: false,
                    run: collect(seen),
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(1000);
                await c.stop();
                expect(seen).toEqual(['2026-01-14T17:00:00.000Z']);
            });

            it('should run a local time the spring-forward change skips at the end of the gap', async () => {
                vi.useFakeTimers({ now: new Date('2026-03-29T00:00:00.500Z') });

                const seen: string[] = [];
                const c = defineScheduledComponent({
                    schedule: '30 2 * * *',
                    timezone: 'Europe/Berlin', // 02:30 does not exist on 2026-03-29
                    runOnStart: false,
                    run: collect(seen),
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000);
                await c.stop();
                expect(seen).toEqual([
                    '2026-03-29T01:00:00.000Z', // 03:00 CEST
                    '2026-03-30T00:30:00.000Z', // 02:30 CEST
                ]);
            });

            it('should run interval jobs in both occurrences of a fall-back hour', async () => {
                vi.useFakeTimers({ now: new Date('2026-10-25T00:40:00.500Z') });

                const seen: string[] = [];
                const c = defineScheduledComponent({
                    schedule: '*/15 * * * *',
                    timezone: 'Europe/Berlin',
                    runOnStart: false,
                    run: collect(seen),
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(100 * 60 * 1000);
                await c.stop();
                expect(seen).toEqual([
                    '2026-10-25T00:45:00.000Z', // 02:45 CEST
                    '2026-10-25T01:00:00.000Z',
                    '2026-10-25T01:15:00.000Z',
                    '2026-10-25T01:30:00.000Z',
                    '2026-10-25T01:45:00.000Z',
                    '2026-10-25T02:00:00.000Z', // 03:00 CET
                    '2026-10-25T02:15:00.000Z',
                ]);
            });

            it('should schedule interval jobs in a repeated hour without spinning', async () => {
                // 01:10 EST, the second occurrence of 01:xx.
                vi.useFakeTimers({ now: new Date('2026-11-01T06:10:00.500Z') });

                const seen: string[] = [];
                const c = defineScheduledComponent({
                    schedule: '*/15 * * * *',
                    timezone: 'America/New_York',
                    runOnStart: false,
                    run: collect(seen),
                });

                await c.start();
                await vi.advanceTimersByTimeAsync(100);
                expect(seen).toEqual([]);
                expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
                await vi.advanceTimersByTimeAsync(55 * 60 * 1000);
                await c.stop();
                expect(seen).toEqual([
                    '2026-11-01T06:15:00.000Z',
                    '2026-11-01T06:30:00.000Z',
                    '2026-11-01T06:45:00.000Z',
                    '2026-11-01T07:00:00.000Z', // 02:00 EST
                ]);
            });
        });
    });

    describe('clock', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        it('should arm no timer of its own and run each slot when the clock reaches it', async () => {
            // fakes setTimeout only: Date stays real, getTimerCount() counts the global timers
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

            const baseline = vi.getTimerCount();
            const clock = new FakeClock(new Date('2030-01-15T10:00:00.500Z'));
            const seen: string[] = [];
            const c = defineScheduledComponent({
                schedule: '* * * * * *',
                clock,
                run: async ({ scheduledAt }) => {
                    seen.push(scheduledAt.toISOString());
                },
            });

            await c.start();
            expect(seen).toEqual(['2030-01-15T10:00:00.500Z']);
            expect(vi.getTimerCount()).toBe(baseline);
            expect(clock.timerCount).toBe(1);

            clock.advance(499);
            await drain();
            expect(seen).toHaveLength(1);

            clock.advance(1);
            await drain();
            expect(seen).toEqual(['2030-01-15T10:00:00.500Z', '2030-01-15T10:00:01.000Z']);
            expect(vi.getTimerCount()).toBe(baseline);

            await c.stop();
            expect(clock.timerCount).toBe(0);
        });

        it('should take status() times from the clock', async () => {
            const clock = new FakeClock(new Date('2030-01-15T10:00:00.000Z'));
            const gate = Promise.withResolvers<void>();
            let passes = 0;
            const c = defineScheduledComponent({
                schedule: '* * * * * *',
                clock,
                run: async () => {
                    passes++;

                    if (passes === 2) {
                        await gate.promise;
                    }
                },
            });

            await c.start();
            expect(c.status()).toEqual({
                lastSuccessAt: Date.parse('2030-01-15T10:00:00.000Z'),
                lastRunAt: Date.parse('2030-01-15T10:00:00.000Z'),
                runningSince: undefined,
            });

            clock.advance(1000);
            expect(c.status().runningSince).toBe(Date.parse('2030-01-15T10:00:01.000Z'));

            clock.advance(250);
            gate.resolve();
            await c.settled();
            expect(c.status()).toEqual({
                lastSuccessAt: Date.parse('2030-01-15T10:00:01.250Z'),
                lastRunAt: Date.parse('2030-01-15T10:00:01.250Z'),
                runningSince: undefined,
            });
            await c.stop();
        });

        it('should evaluate the first slot from the clock\'s time', async () => {
            const clock = new FakeClock(new Date('2030-01-15T10:00:00.000Z'));
            const seen: string[] = [];
            const c = defineScheduledComponent({
                schedule: '0 0 * * *',
                timezone: 'UTC',
                runOnStart: false,
                clock,
                run: async ({ scheduledAt }) => {
                    seen.push(scheduledAt.toISOString());
                },
            });

            await c.start();
            clock.advance(14 * 60 * 60 * 1000);
            await drain();
            await c.stop();
            expect(seen).toEqual(['2030-01-16T00:00:00.000Z']);
        });

        it('should run each slot on time with whole-ms dates when now() has fractions', async () => {
            // a clock like performance.timeOrigin + performance.now(): 0.25 ms before a slot
            const clock = new FakeClock(Date.parse('2030-01-15T10:00:00.000Z') - 0.25);
            const seen: string[] = [];
            const c = defineScheduledComponent({
                schedule: '* * * * * *',
                clock,
                run: async ({ scheduledAt }) => {
                    seen.push(scheduledAt.toISOString());
                },
            });

            await c.start();
            expect(seen).toEqual(['2030-01-15T09:59:59.999Z']);
            expect(c.status().lastSuccessAt).toBe(Date.parse('2030-01-15T10:00:00.000Z') - 0.25);

            // a wait below 1 ms is armed as 1 ms (as setTimeout does): the slot fires 0.75 ms late
            clock.advance(1);
            await drain();
            expect(seen).toHaveLength(2);
            clock.advance(1000);
            await drain();
            await c.stop();
            expect(seen).toEqual([
                '2030-01-15T09:59:59.999Z',
                '2030-01-15T10:00:00.000Z',
                '2030-01-15T10:00:01.000Z',
            ]);
        });

        it('should not run a slot again when now() is a fraction past it', async () => {
            const clock = new FakeClock(Date.parse('2030-01-15T10:00:00.000Z') + 0.5);
            const seen: string[] = [];
            const c = defineScheduledComponent({
                schedule: '* * * * * *',
                runOnStart: false,
                clock,
                run: async ({ scheduledAt }) => {
                    seen.push(scheduledAt.toISOString());
                },
            });

            await c.start();
            clock.advance(999);
            await drain();
            expect(seen).toEqual([]);
            clock.advance(0.5);
            await drain();
            await c.stop();
            expect(seen).toEqual(['2030-01-15T10:00:01.000Z']);
        });

        it('should hand the pass a signal that stop() aborts', async () => {
            const clock = new FakeClock();
            const gate = Promise.withResolvers<void>();
            const signals: AbortSignal[] = [];
            const c = defineScheduledComponent({
                schedule: '0 0 1 1 *',
                clock,
                run: async ({ signal }) => {
                    signals.push(signal);
                    await gate.promise;
                },
            });
            const started = c.start();

            expect(signals[0]?.aborted).toBe(false);
            await c.stop();
            expect(signals[0]?.aborted).toBe(true);
            gate.resolve();
            await started;
        });
    });

    it('should hand a pass started after stop() and start() a signal that is not aborted', async () => {
        const clock = new FakeClock(Date.parse('2030-01-15T10:00:00.500Z'));
        const gate = Promise.withResolvers<void>();
        const signals: AbortSignal[] = [];
        const c = defineScheduledComponent({
            schedule: '* * * * * *',
            clock,
            run: async ({ signal }) => {
                signals.push(signal);

                if (signals.length === 1) {
                    await gate.promise;
                }
            },
        });
        const started = c.start();

        await c.stop();
        gate.resolve();
        await started;
        await c.settled();
        expect(signals[0]?.aborted).toBe(true);

        await c.start(); // the start pass of the restart
        clock.advance(500); // and the tick at :01
        await drain();
        expect(signals).toHaveLength(3);
        expect(signals[1]?.aborted).toBe(false);
        expect(signals[2]?.aborted).toBe(false);
        expect(signals[0]?.aborted).toBe(true);
        await c.stop();
    });

    it('should abort the signal of a pass that stops its own component and still settle', async () => {
        const clock = new FakeClock();
        const seen: boolean[] = [];
        const c = defineScheduledComponent({
            schedule: '0 0 1 1 *',
            clock,
            run: async ({ signal }) => {
                seen.push(signal.aborted);
                await c.stop();
                seen.push(signal.aborted);
            },
        });

        await c.start();
        await c.settled();
        expect(seen).toEqual([false, true]);
        expect(c.status().runningSince).toBeUndefined();
        expect(c.status().lastSuccessAt).toBe(0);
        expect(clock.timerCount).toBe(0);
    });

    it('should not start a second pass when a run calls start() before its first await', async () => {
        const clock = new FakeClock();
        const gate = Promise.withResolvers<void>();
        const signals: AbortSignal[] = [];
        const c = defineScheduledComponent({
            schedule: '0 0 1 1 *',
            clock,
            run: async ({ signal }) => {
                signals.push(signal);
                void c.start();
                await gate.promise;
            },
        });
        const started = c.start();

        await drain();
        expect(signals).toHaveLength(1);
        await c.stop();
        expect(signals[0]?.aborted).toBe(true);
        gate.resolve();
        await started;
        await c.settled();
    });

    it('should export a system clock over the global timers', async () => {
        vi.useFakeTimers({ now: new Date('2026-01-15T10:00:00.000Z') });

        try {
            const baseline = vi.getTimerCount();
            let fired = 0;

            expect(systemClock.now()).toBe(Date.parse('2026-01-15T10:00:00.000Z'));

            const timer = systemClock.setTimeout(() => {
                fired++;
            }, 1000);

            expect(vi.getTimerCount()).toBe(baseline + 1);
            systemClock.setTimeout(() => {
                fired++;
            }, 500);
            timer.clear();
            await vi.advanceTimersByTimeAsync(1000);
            expect(fired).toBe(1);
            expect(vi.getTimerCount()).toBe(baseline);
        } finally {
            vi.useRealTimers();
        }
    });

    describe('status and hook context', () => {
        const T0 = Date.parse('2030-01-15T10:00:00.000Z');

        it('should set lastErrorAt and lastRunAt for a failed pass and leave lastSuccessAt', async () => {
            const clock = new FakeClock(T0);
            let passes = 0;
            const c = defineScheduledComponent({
                schedule: '* * * * * *',
                clock,
                run: async () => {
                    passes++;

                    if (passes === 2) {
                        throw new Error('x');
                    }
                },
            });

            await c.start();
            clock.advance(1000);
            await drain();
            expect(c.status()).toEqual({
                lastSuccessAt: T0,
                lastErrorAt: T0 + 1000,
                lastRunAt: T0 + 1000,
                runningSince: undefined,
            });
            await c.stop();
        });

        it('should set lastSuccessAt and lastRunAt for a successful pass and leave lastErrorAt', async () => {
            const clock = new FakeClock(T0);
            let passes = 0;
            const c = defineScheduledComponent({
                schedule: '* * * * * *',
                clock,
                run: async () => {
                    passes++;

                    if (passes === 1) {
                        throw new Error('x');
                    }
                },
            });

            await c.start();
            expect(c.status()).toEqual({
                lastErrorAt: T0, 
                lastRunAt: T0, 
                runningSince: undefined, 
            });
            clock.advance(1000);
            await drain();
            expect(c.status()).toEqual({
                lastSuccessAt: T0 + 1000,
                lastErrorAt: T0,
                lastRunAt: T0 + 1000,
                runningSince: undefined,
            });
            await c.stop();
        });

        it('should pass the pass\'s scheduledAt and the component\'s name to onError', async () => {
            const clock = new FakeClock(T0 + 250);
            const failure = new Error('x');
            const seen: unknown[][] = [];
            const c = defineScheduledComponent({
                name: 'cleanup',
                schedule: '* * * * * *',
                clock,
                hooks: {
                    onError: (error, context) => {
                        seen.push([error, context.scheduledAt.toISOString(), context.name]);
                    },
                },
                run: async () => {
                    throw failure;
                },
            });

            await c.start();
            clock.advance(750);
            await drain();
            await c.stop();
            expect(seen).toEqual([
                [failure, '2030-01-15T10:00:00.250Z', 'cleanup'], // the start pass: when start() ran it
                [failure, '2030-01-15T10:00:01.000Z', 'cleanup'],
            ]);
        });

        it('should pass no name to onError when the component has none', async () => {
            const clock = new FakeClock(T0);
            const seen: unknown[] = [];
            const c = defineScheduledComponent({
                schedule: '* * * * * *',
                clock,
                hooks: {
                    onError: (_error, context) => {
                        seen.push(context);
                    },
                },
                run: async () => {
                    throw new Error('x');
                },
            });

            await c.start();
            await c.stop();
            expect(seen).toEqual([{ scheduledAt: new Date(T0), name: undefined }]);
        });

        it('should report a rejected acquire with the tick\'s slot and leave the status as it was', async () => {
            const clock = new FakeClock(T0 + 500);
            const lock = new MemoryScheduleLock({ clock });
            const failure = new Error('down');

            lock.acquireError = failure;

            const seen: unknown[][] = [];
            const c = defineScheduledComponent({
                name: 'cleanup',
                schedule: '* * * * * *',
                lock,
                clock,
                hooks: {
                    onError: (error, context) => {
                        seen.push([error, context.scheduledAt.toISOString(), context.name]);
                    },
                },
                run: async () => {},
            });

            await c.start();
            clock.advance(500);
            await drain();
            await c.stop();
            expect(seen).toEqual([[failure, '2030-01-15T10:00:01.000Z', 'cleanup']]);
            expect(c.status()).toEqual({ runningSince: undefined });
        });

        it('should pass the slot, the name and the reason locked to onSkip and leave the status as it was', async () => {
            const clock = new FakeClock(T0 + 500);
            const lock = new MemoryScheduleLock({ clock });

            // another replica holds :01
            await lock.acquire('cleanup:2030-01-15T10:00:01.000Z', 60_000);

            const skipped: unknown[][] = [];
            const c = defineScheduledComponent({
                name: 'cleanup',
                schedule: '* * * * * *',
                lock,
                lockTtlMs: 5000,
                clock,
                hooks: {
                    onSkip: (scheduledAt, context) => {
                        skipped.push([scheduledAt.toISOString(), context]);
                    },
                },
                run: async () => {},
            });

            await c.start();
            clock.advance(500);
            await drain();
            expect(skipped).toEqual([
                ['2030-01-15T10:00:01.000Z', {
                    scheduledAt: new Date(T0 + 1000), 
                    name: 'cleanup', 
                    reason: 'locked', 
                }],
            ]);
            await c.stop();
            expect(c.status()).toEqual({ runningSince: undefined });
        });

        it('should still record a failed pass when onError throws', async () => {
            const clock = new FakeClock(T0);
            const c = defineScheduledComponent({
                schedule: '* * * * * *',
                clock,
                hooks: {
                    onError: () => {
                        throw new Error('hook');
                    },
                },
                run: async () => {
                    throw new Error('x');
                },
            });

            await expect(c.start()).resolves.toBeUndefined();
            expect(c.status()).toEqual({
                lastErrorAt: T0, 
                lastRunAt: T0, 
                runningSince: undefined, 
            });
            await c.stop();
        });
    });

    describe('a tick during a pass', () => {
        const T0 = Date.parse('2030-01-15T10:00:00.500Z');

        const define = (clock: FakeClock, options: { lock?: MemoryScheduleLock, throwingHook?: boolean } = {}) => {
            const entered: string[] = [];
            const skipped: string[] = [];
            let gate = Promise.withResolvers<void>();
            const hooks = {
                onSkip: (scheduledAt: Date, context: { reason: string }) => {
                    skipped.push(`${scheduledAt.toISOString()} ${context.reason}`);

                    if (options.throwingHook) {
                        throw new Error('hook');
                    }
                },
            };
            const run = async ({ scheduledAt }: { scheduledAt: Date }) => {
                entered.push(scheduledAt.toISOString());
                await gate.promise;
            };
            const component = options.lock ?
                defineScheduledComponent({
                    name: 'cleanup',
                    schedule: '* * * * * *',
                    lock: options.lock,
                    clock,
                    hooks,
                    run,
                }) :
                defineScheduledComponent({
                    schedule: '* * * * * *',
                    runOnStart: false,
                    clock,
                    hooks,
                    run,
                });

            return {
                component,
                entered,
                skipped,
                release: () => {
                    gate.resolve();
                    gate = Promise.withResolvers<void>();
                },
            };
        };

        const walk = async (clock: FakeClock, seconds: number) => {
            for (let i = 0; i < seconds; i++) {
                clock.advance(1000);
                await drain();
            }
        };

        it('should report each slot that comes due during a pass once as running and start no second pass', async () => {
            const clock = new FakeClock(T0);
            const {
                component,
                entered,
                skipped,
                release,
            } = define(clock);

            await component.start();
            await walk(clock, 3); // :01 runs, :02 and :03 come due while it does
            expect(entered).toEqual(['2030-01-15T10:00:01.000Z']);
            expect(skipped).toEqual(['2030-01-15T10:00:02.000Z running', '2030-01-15T10:00:03.000Z running']);

            release();
            await drain();
            await walk(clock, 1);
            expect(entered).toEqual(['2030-01-15T10:00:01.000Z', '2030-01-15T10:00:04.000Z']);
            expect(skipped).toHaveLength(2);
            release();
            await component.stop();
            await component.settled();
        });

        it('should not acquire the lock for a slot dropped while a pass runs', async () => {
            const clock = new FakeClock(T0);
            const lock = new MemoryScheduleLock({ clock });
            const {
                component,
                entered,
                skipped,
                release,
            } = define(clock, { lock });

            await component.start();
            await walk(clock, 2);
            release();
            await drain();
            await walk(clock, 1);
            release();
            await component.stop();
            await component.settled();
            expect(entered).toEqual(['2030-01-15T10:00:01.000Z', '2030-01-15T10:00:03.000Z']);
            expect(skipped).toEqual(['2030-01-15T10:00:02.000Z running']);
            expect(lock.acquired.map(({ key }) => key)).toEqual([
                'cleanup:2030-01-15T10:00:01.000Z',
                'cleanup:2030-01-15T10:00:03.000Z',
            ]);
        });

        it('should start no second pass when onSkip throws', async () => {
            const clock = new FakeClock(T0);
            const {
                component,
                entered,
                skipped,
                release,
            } = define(clock, { throwingHook: true });

            await component.start();
            await walk(clock, 2);
            expect(entered).toEqual(['2030-01-15T10:00:01.000Z']);
            expect(skipped).toEqual(['2030-01-15T10:00:02.000Z running']);
            release();
            await drain();
            await walk(clock, 1);
            expect(entered).toEqual(['2030-01-15T10:00:01.000Z', '2030-01-15T10:00:03.000Z']);
            release();
            await component.stop();
            await component.settled();
        });
    });

    describe('unref', () => {
        it('should unref every timer it arms: slot waits, capped re-waits and the next slot', async () => {
            const clock = new UnrefClock(Date.parse('2030-01-15T10:00:00.000Z'));
            const seen: string[] = [];
            const c = defineScheduledComponent({
                schedule: '0 2 10 * * *', // 10:02:00, two minutes away: several capped waits
                timezone: 'UTC',
                runOnStart: false,
                unref: true,
                clock,
                run: async ({ scheduledAt }) => {
                    seen.push(scheduledAt.toISOString());
                },
            });

            await c.start();
            clock.advance(120_000);
            await drain();
            await c.stop();
            expect(seen).toEqual(['2030-01-15T10:02:00.000Z']);
            expect(clock.armedCount).toBeGreaterThan(4);
            expect(clock.unrefCount).toBe(clock.armedCount);
        });

        it('should unref every timer it arms in a repeated hour', async () => {
            // 01:10 EST, the second occurrence of 01:xx
            const clock = new UnrefClock(Date.parse('2026-11-01T06:10:00.500Z'));
            const seen: string[] = [];
            const c = defineScheduledComponent({
                schedule: '*/15 * * * *',
                timezone: 'America/New_York',
                runOnStart: false,
                unref: true,
                clock,
                run: async ({ scheduledAt }) => {
                    seen.push(scheduledAt.toISOString());
                },
            });

            await c.start();

            for (let i = 0; i < 55; i++) {
                clock.advance(60_000);
                await drain(); // settles the pass, else the next slot is dropped as running
            }

            await c.stop();
            expect(seen).toEqual([
                '2026-11-01T06:15:00.000Z',
                '2026-11-01T06:30:00.000Z',
                '2026-11-01T06:45:00.000Z',
                '2026-11-01T07:00:00.000Z', // 02:00 EST
            ]);
            expect(clock.armedCount).toBeGreaterThan(1);
            expect(clock.unrefCount).toBe(clock.armedCount);
        });

        it('should unref no timer by default', async () => {
            const clock = new UnrefClock(Date.parse('2030-01-15T10:00:00.000Z'));
            const c = defineScheduledComponent({
                schedule: '0 2 10 * * *',
                timezone: 'UTC',
                clock,
                run: async () => {},
            });

            await c.start();
            clock.advance(120_000);
            await drain();
            await c.stop();
            expect(clock.armedCount).toBeGreaterThan(4);
            expect(clock.unrefCount).toBe(0);
        });

        it('should unref a timer of the system clock', () => {
            const baseline = refTimers();
            const timer = systemClock.setTimeout(() => {}, 60_000);

            try {
                expect(refTimers()).toBe(baseline + 1);
                timer.unref?.();
                expect(refTimers()).toBe(baseline);
            } finally {
                timer.clear();
            }
        });

        it('should not hold the event loop open on the system clock with unref', async () => {
            const baseline = refTimers();
            const held = defineScheduledComponent({
                schedule: '0 0 1 1 *', 
                runOnStart: false, 
                run: async () => {}, 
            });
            const unrefed = defineScheduledComponent({
                schedule: '0 0 1 1 *',
                runOnStart: false,
                unref: true,
                run: async () => {},
            });

            try {
                await unrefed.start();
                expect(refTimers()).toBe(baseline);
                await held.start();
                expect(refTimers()).toBe(baseline + 1);
            } finally {
                await unrefed.stop();
                await held.stop();
            }
        });
    });

    it('should reject an invalid timezone at definition, before any pass', () => {
        let passes = 0;

        expect(() => defineScheduledComponent({
            schedule: '* * * * *',
            timezone: 'Mars/Olympus',
            run: async () => {
                passes++;
            },
        })).toThrow('Mars/Olympus');
        expect(passes).toBe(0);
    });

    it('should require a name when a lock is set', () => {
        // @ts-expect-error a lock needs a name
        expect(() => defineScheduledComponent({
            schedule: '* * * * *',
            lock: new MemoryScheduleLock(),
            run: async () => {},
        })).toThrow('name');
        expect(() => defineScheduledComponent({
            name: '',
            schedule: '* * * * *',
            lock: new MemoryScheduleLock(),
            run: async () => {},
        })).toThrow('name');
    });

    it('should reject an expression without a future run at definition', () => {
        expect(() => defineScheduledComponent({
            schedule: '0 0 31 2 *',
            runOnStart: false,
            run: async () => {},
        })).toThrow('0 0 31 2 *');
    });

    it('should reject a lockTtlMs that is not a positive finite number', () => {
        for (const lockTtlMs of [0, -1, NaN, Infinity]) {
            expect(() => defineScheduledComponent({
                name: 'cleanup',
                schedule: '* * * * *',
                lock: new MemoryScheduleLock(),
                lockTtlMs,
                run: async () => {},
            })).toThrow(`Invalid lockTtlMs: ${lockTtlMs}`);
        }
    });

    it('should reject a seven-field expression at definition', () => {
        expect(() => defineScheduledComponent({
            schedule: '0 0 0 * * * 2027',
            run: async () => {},
        })).toThrow('0 0 0 * * * 2027');
    });
});
