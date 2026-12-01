# frozen_string_literal: true

require 'minitest/autorun'
require_relative '../src/pinbot'

class PinArchiveTest < Minitest::Test
  Server = Struct.new(:text_channels)
  Event = Struct.new(:server, :channel)
  Message = Struct.new(:id, :channel, :content, :timestamp, :attachments, :author, :link)
  Attachment = Struct.new(:url, :image?)
  Author = Struct.new(:display_name, :avatar_url)

  class Channel
    attr_reader :id, :name, :server, :pin_requests, :history_requests
    attr_accessor :messages

    def initialize(id, name, server)
      @id, @name, @server = id, name, server
      @messages = []
      @pin_requests = []
      @history_requests = []
      server.text_channels << self
    end

    def pins(limit:)
      @pin_requests << limit
      messages.dup
    end

    def history(limit, before)
      @history_requests << before
      messages.select { |message| !before || message.id < before }.sort_by(&:id).reverse.take(limit)
    end
  end

  def setup
    @original_archive = $pin_archive
    @now = 0
    $pin_archive = @archive = PinArchive.new(clock: -> { @now })
    @server = Server.new([])
  end

  def teardown
    $pin_archive = @original_archive
  end

  def test_startup_warms_older_channels_and_only_the_latest_refreshes_after_four_hours
    latest = Channel.new(1, 'pins-070', @server)
    older = Channel.new(2, 'pins-069', @server)
    general = Channel.new(3, 'general', @server)
    @archive.warm(@server)

    assert_equal [nil], older.pin_requests
    assert_empty latest.pin_requests
    assert_empty general.pin_requests

    assert_empty @archive.fetch(latest).pins
    new_pin = build_pin(latest, 10)
    latest.messages << new_pin
    @now = PinArchive::ACTIVE_CHANNEL_TTL - 1
    assert_empty @archive.fetch(latest).pins

    @now += 1
    assert_equal [new_pin], @archive.fetch(latest).pins
    assert_empty @archive.fetch(older).pins
    assert_equal [nil], older.pin_requests
    assert_equal [nil, nil], latest.pin_requests
  end

  def test_former_latest_channel_gets_one_final_refresh_when_it_becomes_older
    closing = Channel.new(1, 'pins-099', @server)
    @archive.fetch(closing)
    last_pin = build_pin(closing, 10)
    closing.messages << last_pin
    latest = Channel.new(2, 'pins-100', @server)

    assert_equal [last_pin], @archive.fetch(closing).pins
    @now += PinArchive::ACTIVE_CHANNEL_TTL
    assert_equal [last_pin], @archive.fetch(closing).pins
    assert_equal [nil, nil], closing.pin_requests
    assert_empty latest.pin_requests
  end

  def test_concurrent_cache_misses_share_one_request_and_retry_after_failure
    channel = Channel.new(1, 'pins-068', @server)
    started = Queue.new
    resume = Queue.new
    channel.define_singleton_method(:pins) do |limit:|
      pins = super(limit: limit)
      raise 'Discord request failed' if pin_requests.size == 1
      raise 'Unexpected duplicate request' if pin_requests.size > 2

      started << true
      resume.pop
      pins
    end

    assert_raises(RuntimeError) { @archive.fetch(channel) }
    first = Thread.new { @archive.fetch(channel) }
    assert started.pop(timeout: 2)
    second = Thread.new { @archive.fetch(channel) }
    resume << true
    assert_same first.value, second.value
    assert_equal [nil, nil], channel.pin_requests
  end

  def test_commands_share_imported_history_across_pages_and_reuse_the_original_date
    channel = Channel.new(1, 'pins-060', @server)
    marker = build_pin(channel, 1, content: '`----------2016-10-13----------`')
    image = Attachment.new('https://cdn.discordapp.com/attachments/1/2/pin.png?ex=old&hm=old', true)
    image_pin = build_pin(channel, 2, content: '`12:34` pin', attachments: [image])
    channel.messages = [marker, image_pin] + (3..101).map { |id| build_pin(channel, id) }
    event = Event.new(@server, channel)

    assert_equal image_pin, random_image_pin(event)
    assert_includes channel.messages.drop(1), random_pin(event)
    assert_equal 100, historical_pin_candidates(event, Date.new(2026, 10, 13)).size
    (_pin, timestamp), available_years = detective_pin_and_years(event)
    assert_equal 2016, timestamp.year
    assert_equal [2016], available_years
    embed = pin_embed(image_pin)
    assert_includes embed['fields'].first['value'], '10/13/2016 12:34 PM'
    assert_equal image.url.split('?').first, embed['image']['url']
    assert_equal [nil, 2], channel.history_requests
    assert_empty channel.pin_requests
  end

  private

  def build_pin(channel, id, content: 'pin', attachments: [])
    Message.new(id, channel, content, Time.utc(2024, 1, 1), attachments, Author.new('Pin author', nil),
                "https://discord.com/channels/1/#{channel.id}/#{id}")
  end
end
