# frozen_string_literal: true

require 'date'

class PinArchive
  ACTIVE_CHANNEL_TTL = 4 * 60 * 60
  HISTORY_PAGE_SIZE = 100
  FIRST_DISCORD_CHANNEL_NUMBER = 68

  # Slack imports used a message such as `----------2016-10-13----------` to start each day.
  TIMESTAMP_MESSAGE_PREFIX = '`----------'
  TIMESTAMP_MESSAGE_POSTFIX = '----------`'

  PinList = Data.define(:pins, :image_pins, :timestamps)
  Entry = Struct.new(:mutex, :list, :expires_at)

  def initialize(clock: -> { Process.clock_gettime(Process::CLOCK_MONOTONIC) })
    @clock = clock
    @entries = {}
    @mutex = Mutex.new
  end

  def channels(server)
    server.text_channels.select { |channel| channel_number(channel) }
  end

  def fetch(channel)
    entry = @mutex.synchronize { @entries[channel.id] ||= Entry.new(Mutex.new) }
    entry.mutex.synchronize do
      active = latest_channel(channel.server)&.id == channel.id
      if entry.list
        return entry.list if active && entry.expires_at && @clock.call < entry.expires_at
        return entry.list if !active && !entry.expires_at
      end

      # When a channel closes, fetch once more to capture pins added since its last refresh.
      entry.list = load_pins(channel)
      entry.expires_at = active ? @clock.call + ACTIVE_CHANNEL_TTL : nil
      entry.list
    end
  end

  def warm(server)
    latest = latest_channel(server)
    channels(server).each do |channel|
      fetch(channel) unless channel.id == latest.id
    rescue StandardError => error
      warn("Could not warm pin archive channel #{channel.id}: #{error.class}")
    end
  end

  def timestamp(pin)
    return discord_timestamp(pin) unless imported?(pin.channel)

    fetch(pin.channel).timestamps.fetch(pin.id) do
      marker = pin.channel.history(HISTORY_PAGE_SIZE, pin.id).select { |message| timestamp_marker?(message) }.max_by(&:id)
      imported_timestamp(pin, marker && marker_date(marker))
    end
  end

  private

  def imported?(channel)
    number = channel_number(channel)
    number && number < FIRST_DISCORD_CHANNEL_NUMBER
  end

  def channel_number(channel)
    channel.name[/[0-9]+/]&.to_i
  end

  def latest_channel(server)
    channels(server).max_by { |channel| [channel_number(channel), channel.id] }
  end

  def load_pins(channel)
    imported = imported?(channel)
    messages = imported ? imported_history(channel).sort_by(&:id) : channel.pins(limit: nil)
    pins = []
    timestamps = {}
    date = nil
    messages.each do |message|
      if timestamp_marker?(message)
        date = marker_date(message) if imported
        next
      end

      pins << message
      timestamps[message.id] = imported ? imported_timestamp(message, date) : discord_timestamp(message)
    end
    image_pins = pins.select { |pin| pin.attachments.any?(&:image?) }
    PinList.new(pins.freeze, image_pins.freeze, timestamps.freeze)
  end

  def imported_history(channel)
    messages = []
    before = nil
    loop do
      page = channel.history(HISTORY_PAGE_SIZE, before)
      messages.concat(page)
      return messages if page.size < HISTORY_PAGE_SIZE

      before = page.min_by(&:id).id
    end
  end

  def timestamp_marker?(message)
    message.content.include?(TIMESTAMP_MESSAGE_PREFIX)
  end

  def marker_date(message)
    message.content.delete_prefix(TIMESTAMP_MESSAGE_PREFIX).delete_suffix(TIMESTAMP_MESSAGE_POSTFIX)
  end

  def imported_timestamp(pin, date)
    return pin.timestamp unless date

    time = pin.content[/[0-9]{2}:[0-9]{2}/] || '00:00'
    DateTime.iso8601("#{date}T#{time}")
  rescue Date::Error
    pin.timestamp
  end

  def discord_timestamp(pin)
    pin.timestamp.to_datetime.new_offset('-05:00')
  end
end
