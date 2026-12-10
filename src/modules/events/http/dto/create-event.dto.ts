import { IsInt, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { MAX_ROWS, MAX_SEATS_PER_ROW } from '../../domain/seat-id';
import { EVENT_NAME_MAX_LENGTH } from '../../domain/event';

export const ISO_DATE_TIME_HINT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export class CreateEventDto {
  @IsString()
  @MinLength(1)
  @MaxLength(EVENT_NAME_MAX_LENGTH)
  readonly name!: string;

  @IsString()
  @Matches(ISO_DATE_TIME_HINT, {
    message: 'startsAt deve ser uma data ISO-8601 (ex.: 2027-03-10T20:00:00Z)',
  })
  readonly startsAt!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_ROWS)
  readonly rows!: number;

  @IsInt()
  @Min(1)
  @Max(MAX_SEATS_PER_ROW)
  readonly seatsPerRow!: number;
}
