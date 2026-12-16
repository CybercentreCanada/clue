import { expectTypeOf, it } from 'vitest';
import { hdelete, hget, hpatch, hpost, hput } from './index';

it('models missing API responses in the public HTTP method return types', () => {
  type Response = { value: string };
  type MaybeResponse = Response | null | undefined;

  expectTypeOf<Awaited<ReturnType<typeof hget<Response>>>>().toEqualTypeOf<MaybeResponse>();
  expectTypeOf<Awaited<ReturnType<typeof hpost<Response>>>>().toEqualTypeOf<MaybeResponse>();
  expectTypeOf<Awaited<ReturnType<typeof hput<Response>>>>().toEqualTypeOf<MaybeResponse>();
  expectTypeOf<Awaited<ReturnType<typeof hpatch<Response>>>>().toEqualTypeOf<MaybeResponse>();
  expectTypeOf<Awaited<ReturnType<typeof hdelete<Response>>>>().toEqualTypeOf<MaybeResponse>();
});
