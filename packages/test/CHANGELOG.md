# Changelog

## [0.1.5](https://github.com/tada5hi/hubwire/compare/test-v0.1.4...test-v0.1.5) (2026-12-28)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * hubwire bumped from ^0.2.4 to ^0.2.5
  * peerDependencies
    * hubwire bumped from ^0.2.4 to ^0.2.5

## [0.1.4](https://github.com/tada5hi/hubwire/compare/test-v0.1.3...test-v0.1.4) (2026-12-27)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * hubwire bumped from ^0.2.3 to ^0.2.4
  * peerDependencies
    * hubwire bumped from ^0.2.3 to ^0.2.4

## [0.1.3](https://github.com/tada5hi/hubwire/compare/test-v0.1.2...test-v0.1.3) (2026-11-16)


### Features

* add a clock option and defineIntervalComponent ([#39](https://github.com/tada5hi/hubwire/issues/39)) ([f64c39a](https://github.com/tada5hi/hubwire/commit/f64c39a9f3652c9ad0bb5c6172655bf12e7647e1))
* component group, unref, pass status and hook context, epoch-ms clock ([#41](https://github.com/tada5hi/hubwire/issues/41)) ([a88aa46](https://github.com/tada5hi/hubwire/commit/a88aa468a53593d8a4b31639cbfbc9136a99cdee))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * hubwire bumped from ^0.2.2 to ^0.2.3
  * peerDependencies
    * hubwire bumped from ^0.2.2 to ^0.2.3

## [0.1.2](https://github.com/tada5hi/hubwire/compare/test-v0.1.1...test-v0.1.2) (2026-10-17)


### Features

* lock, timezone and scheduledAt for scheduled components ([#24](https://github.com/tada5hi/hubwire/issues/24)) ([a492e76](https://github.com/tada5hi/hubwire/commit/a492e76034b77d43ac0f8db5d461c69b62a8f7ec))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * hubwire bumped from ^0.2.1 to ^0.2.2
  * peerDependencies
    * hubwire bumped from ^0.2.1 to ^0.2.2

## [0.1.1](https://github.com/tada5hi/hubwire/compare/test-v0.1.0...test-v0.1.1) (2026-10-16)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * hubwire bumped from ^0.2.0 to ^0.2.1
  * peerDependencies
    * hubwire bumped from ^0.2.0 to ^0.2.1

## 0.1.0 (2026-10-16)


### ⚠ BREAKING CHANGES

* install hubwire, @hubwire/amqp and @hubwire/test.
* install busline instead of synergos, @busline/amqp instead of @synergos/amqp.
* publish() resolves void instead of a boolean; DispatchResult.delivered, RemoteDispatcherHooks (onUndelivered) and RemoteWorkerHooks.onUndelivered are removed; metadata.attempt is replaced by metadata.delivery; IMessageBusDriver.close() is required and the memory driver no longer awaits handlers in publish().

### Features

* one delivery contract for every message bus driver, plus delivery info, expiry, durable subscriptions and draining scheduled passes ([#20](https://github.com/tada5hi/hubwire/issues/20)) ([1aa7c1f](https://github.com/tada5hi/hubwire/commit/1aa7c1f402447b55cd5e5fbe0e91fdc2530af86e))
* rename busline to hubwire ([36687bd](https://github.com/tada5hi/hubwire/commit/36687bd111fc5d8df45e302f97a7c685d5836a53))
* rename synergos to busline ([1cf6aaa](https://github.com/tada5hi/hubwire/commit/1cf6aaa5727800071c6188e6fac0f1f9a33e117d))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * hubwire bumped from ^0.1.0 to ^0.2.0
  * peerDependencies
    * hubwire bumped from ^0.1.0 to ^0.2.0
