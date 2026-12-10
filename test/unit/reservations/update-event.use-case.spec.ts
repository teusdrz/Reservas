import { CreateEventUseCase } from '../../../src/modules/events/application/create-event.use-case';
import { UpdateEventUseCase } from '../../../src/modules/events/application/update-event.use-case';
import { ErrorCode } from '../../../src/shared/domain/error-codes';
import { MutableClock } from '../../support/clock';
import {
  InMemoryDatabase,
  InMemoryEventRepository,
  InMemorySeatInventoryRepository,
} from '../../support/in-memory';

describe('UpdateEventUseCase (controle otimista)', () => {
  async function setup() {
    const db = new InMemoryDatabase();
    const clock = new MutableClock();
    const events = new InMemoryEventRepository(db);
    const update = new UpdateEventUseCase(events, new InMemorySeatInventoryRepository(db), clock);
    const { event } = await new CreateEventUseCase(events, clock).execute({
      name: 'Show',
      startsAt: '2027-03-10T20:00:00Z',
      rows: 1,
      seatsPerRow: 3,
    });
    return { update, eventId: event.id };
  }

  it('aplica a edição e incrementa a versão', async () => {
    const { update, eventId } = await setup();
    const view = await update.execute({ eventId, ifMatch: '"1"', name: 'Novo nome' });
    expect(view.event).toMatchObject({ name: 'Novo nome', version: 2 });
    expect(view.inventory.total).toBe(3);
  });

  it('edição a partir de versão desatualizada → 412', async () => {
    const { update, eventId } = await setup();
    await update.execute({ eventId, ifMatch: '"1"', name: 'A' });
    await expect(update.execute({ eventId, ifMatch: '"1"', name: 'B' })).rejects.toMatchObject({
      code: ErrorCode.VERSION_MISMATCH,
    });
  });

  it('edições concorrentes com o mesmo If-Match: exatamente uma vence', async () => {
    const { update, eventId } = await setup();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        update.execute({ eventId, ifMatch: '"1"', name: `Nome ${i}` }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(9);
  });

  it('sem If-Match → 428', async () => {
    const { update, eventId } = await setup();
    await expect(update.execute({ eventId, ifMatch: undefined, name: 'x' })).rejects.toMatchObject({
      code: ErrorCode.PRECONDITION_REQUIRED,
    });
  });

  it('evento inexistente → 404 (mesmo com If-Match)', async () => {
    const { update } = await setup();
    await expect(
      update.execute({ eventId: 'f'.repeat(24), ifMatch: '"1"', name: 'x' }),
    ).rejects.toMatchObject({
      code: ErrorCode.EVENT_NOT_FOUND,
    });
  });

  it('If-Match fraco/inválido → 412', async () => {
    const { update, eventId } = await setup();
    await expect(update.execute({ eventId, ifMatch: 'W/"1"', name: 'x' })).rejects.toMatchObject({
      code: ErrorCode.VERSION_MISMATCH,
    });
  });
});
