import { Logger } from '@nestjs/common';

process.env.LOG_LEVEL = 'silent';
process.env.OTEL_SDK_DISABLED = 'true';
Logger.overrideLogger(false);
