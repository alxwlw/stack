// @ts-check
// End of the job, a failed or cancelled one included: removes the container by the name main wrote before `docker run`.
import { removeContainer } from './lib.mjs';

const name = process.env.STATE_name;
// After a cancel during `docker run` the container may still be in the making.
if (name) await removeContainer(name, process.env.STATE_cancelled ? 10_000 : 0);
