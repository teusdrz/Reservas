import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CreateEventUseCase } from '../application/create-event.use-case';
import { GetEventQuery, GetSeatMapQuery } from '../application/event.queries';
import type { EventView } from '../application/ports';
import { UpdateEventUseCase } from '../application/update-event.use-case';
import { formatETag } from '../domain/etag';
import type { SeatView } from '../domain/seat-status';
import { CreateEventDto } from './dto/create-event.dto';
import { UpdateEventDto } from './dto/update-event.dto';
import { type EventResponse, presentEvent, presentSeat } from './event.presenter';

@Controller('events')
export class EventsController {
  constructor(
    private readonly createEvent: CreateEventUseCase,
    private readonly updateEvent: UpdateEventUseCase,
    private readonly getEvent: GetEventQuery,
    private readonly getSeatMap: GetSeatMapQuery,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() body: CreateEventDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<EventResponse> {
    const view = await this.createEvent.execute(body);
    response.setHeader('Location', `/events/${view.event.id}`);
    return withETag(response, view);
  }

  @Get(':id')
  async findOne(
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<EventResponse> {
    return withETag(response, await this.getEvent.execute(id));
  }

  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: UpdateEventDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<EventResponse> {
    const view = await this.updateEvent.execute({
      eventId: id,
      ifMatch,
      ...(body.name !== undefined && { name: body.name }),
      ...(body.startsAt !== undefined && { startsAt: body.startsAt }),
    });
    return withETag(response, view);
  }

  @Get(':id/seats')
  async seats(@Param('id') id: string): Promise<SeatView[]> {
    return (await this.getSeatMap.execute(id)).map(presentSeat);
  }
}

function withETag(response: Response, view: EventView): EventResponse {
  response.setHeader('ETag', formatETag(view.event.version));
  return presentEvent(view);
}
