import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { EVENT_NAME_MAX_LENGTH } from '../../domain/event';
import { ISO_DATE_TIME_HINT } from './create-event.dto';

/** Apenas name e startsAt são editáveis; qualquer outro campo é rejeitado (400). */
export class UpdateEventDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(EVENT_NAME_MAX_LENGTH)
  readonly name?: string;

  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_TIME_HINT, {
    message: 'startsAt deve ser uma data ISO-8601 (ex.: 2027-03-10T20:00:00Z)',
  })
  readonly startsAt?: string;
}
