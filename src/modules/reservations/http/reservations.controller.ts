import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CreateReservationUseCase } from '../application/create-reservation.use-case';
import { GetReservationQuery } from '../application/get-reservation.query';
import { CreateReservationDto } from './dto/create-reservation.dto';
import { presentReservation, type ReservationResponse } from './reservation.presenter';

@Controller()
export class ReservationsController {
  constructor(
    private readonly createReservation: CreateReservationUseCase,
    private readonly getReservation: GetReservationQuery,
  ) {}

  @Post('events/:id/reservations')
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Param('id') eventId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: CreateReservationDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReservationResponse> {
    const reservation = await this.createReservation.execute({
      eventId,
      seatIds: body.seatIds,
      idempotencyKey,
    });
    response.setHeader('Location', `/reservations/${reservation.id}`);
    return presentReservation(reservation);
  }

  @Get('reservations/:id')
  async findOne(@Param('id') id: string): Promise<ReservationResponse> {
    return presentReservation(await this.getReservation.execute(id));
  }
}
