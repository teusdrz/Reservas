import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, MaxLength } from 'class-validator';
import { MAX_SEATS_PER_RESERVATION } from '../../domain/seat-selection';

/** Forma do corpo; regras de negócio (existência, repetição) ficam no domínio. */
export class CreateReservationDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SEATS_PER_RESERVATION)
  @IsString({ each: true })
  @MaxLength(4, { each: true })
  readonly seatIds!: string[];
}
