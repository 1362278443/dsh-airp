import jquery from 'jquery';
import lodash from 'lodash';
import * as zod from 'zod';
// Tavern exposes the module namespace: both z.object and z.z.ZodObject are public.
Object.assign(window, { $: jquery, jQuery: jquery, _: lodash, z: zod, zod });
