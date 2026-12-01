# frozen_string_literal: true

require 'minitest/autorun'
require 'minitest/mock'
require_relative '../src/pinbot'

class GameUpdatesTest < Minitest::Test
  CHANNEL_ID = 123
  PIN_LINK = 'https://discord.com/channels/123/456/789'
  Message = Struct.new(:id, :edits) do
    def edit(*args)
      edits << args
    end
  end
  Interaction = Struct.new(:message, :channel_id, :user, :custom_id, :responses, :updates) do
    def respond(**response)
      responses << response
    end

    def update_message(**update)
      updates << update
    end
  end
  Command = Struct.new(:channel, :message, :posts) do
    def send_message(*args)
      posts << args
      message
    end
  end
  Bot = Struct.new(:posts) do
    def send_message(*args)
      posts << args
    end
  end

  def setup
    @original_archive = $pin_archive
    $pin_archive = PinArchive.new
    @message = Message.new(456, [])
    @posts = []
    $bot = Bot.new(@posts)
  end

  def teardown
    $pin_archive = @original_archive
    $pinsweeper_games.clear
    $pin_detective_rounds.clear
    $bot = nil
  end

  def test_detective_command_offers_only_distinct_years_with_archived_pins
    channel = Struct.new(:id, :name, :server).new(CHANNEL_ID, '069')
    author = Struct.new(:display_name, :avatar_url).new('Pin author', nil)
    pin = Struct.new(:id, :channel, :content, :attachments, :timestamp, :link, :author)
    messages = [2016, 2018, 2018, 2024].map.with_index do |year, id|
      pin.new(id, channel, 'A pin', [], Time.utc(year, 6, 1), PIN_LINK, author)
    end
    messages << pin.new(messages.size, channel, '', [], Time.utc(2015, 6, 1), PIN_LINK, author)
    channel.define_singleton_method(:pins) { |limit:| messages }
    command = run_detective_command(channel)

    choices = buttons(command.posts.first.last).map { |button| button.fetch(:label) }
    assert_equal %w[2016 2018 2024], choices.sort
  end

  def test_detective_command_uses_original_years_for_imported_pins
    channel = Struct.new(:id, :name, :server).new(CHANNEL_ID, '001')
    author = Struct.new(:display_name, :avatar_url).new('Pin author', nil)
    pin = Struct.new(:id, :channel, :content, :attachments, :timestamp, :link, :author)
    messages = ['`----------2015-01-01----------`', '`----------2016-01-01----------`', '`12:34` A pin'].map.with_index do |content, id|
      pin.new(id, channel, content, [], Time.utc(2020, 6, 1), PIN_LINK, author)
    end
    channel.define_singleton_method(:history) { |_amount, _before| messages.reverse }

    command = run_detective_command(channel)

    choices = buttons(command.posts.first.last).map { |button| button.fetch(:label) }
    assert_equal ['2016'], choices
    assert_equal 'A pin', command.posts.first[2].first.fetch('description')
  end

  def test_detective_shows_who_guessed_and_reveals_years_only_in_the_result_reply
    round = start_detective
    assert_includes round.content, '📌 🕵️ **Pin Detective**'
    assert_includes round.content, 'No guesses yet.'
    other_year = buttons(round.components).map { |button| button[:label].to_i }.find { |year| year != 2018 }

    first = detective_guess(101, 2018)
    assert_equal [{ content: 'Guess recorded for 2018.', ephemeral: true }], first.responses
    assert_includes @message.edits.last.first, '<@101> has guessed.'
    assert_equal [:clue], @message.edits.last[1]
    assert_equal 4, buttons(@message.edits.last[2]).size

    assert_match(/already guessed/, detective_guess(101, other_year).responses.first[:content])
    assert_match(/unavailable/, detective_guess(102, 1000).responses.first[:content])
    assert_equal 1, @message.edits.size

    detective_guess(102, other_year)
    assert_includes @message.edits.last.first, '<@101> and <@102> have guessed.'
    refute_includes @message.edits.last.first, '2018'
    refute_includes @message.edits.last.first, other_year.to_s
    assert_empty @posts

    detective_guess(103, 2018)
    finish_pin_detective_round(CHANNEL_ID, round)
    assert_match(/has ended/, detective_guess(104, 2018).responses.first[:content])

    assert_equal [:clue], @message.edits.last[1]
    assert_equal [], @message.edits.last[2]
    assert_includes @message.edits.last.first, 'The answer was **2018**.'
    result = result_reply
    assert_includes result, '📌 🕵️ **Pin Detective**'
    assert_includes result, '2 of 3 guessed correctly.'
    assert_includes result, '<@101> guessed 2018 — correct.'
    assert_includes result, "<@102> guessed #{other_year} — incorrect."
    assert_includes result, '<@103> guessed 2018 — correct.'
    assert_includes result, PIN_LINK
  end

  def test_detective_timeout_with_no_guesses_closes_the_original_and_posts_once
    round = start_detective(now: monotonic_now - 301)
    assert_match(/has ended/, detective_guess(101, 2018).responses.first[:content])
    2.times.map { Thread.new { finish_pin_detective_round(CHANNEL_ID, round) } }.each(&:value)

    assert_equal 1, @message.edits.size
    assert_equal [], @message.edits.last[2]
    assert_includes result_reply, 'No guesses were submitted.'
  end

  def test_detective_timeout_wins_over_a_delayed_progress_edit
    round = start_detective
    interaction = button_event('pin-detective:2018', 101)
    responding = Queue.new
    resume = Queue.new
    interaction.define_singleton_method(:respond) do |**response|
      super(**response)
      responding << true
      resume.pop
    end
    worker = Thread.new { handle_pin_detective_guess(interaction) }
    responding.pop
    finish_pin_detective_round(CHANNEL_ID, round)
    resume << true
    worker.value

    assert_equal 1, @message.edits.size
    assert_equal [], @message.edits.last[2]
    assert_includes result_reply, '<@101> guessed 2018 — correct.'
  ensure
    worker&.kill
  end

  def test_pinsweeper_win_counts_one_turn_for_a_cascade_and_reuses_the_result_reply
    game, timer, command = start_pinsweeper
    assert_includes command.posts.first.first, '📌 🧹 **Pinsweeper**'
    assert_includes command.posts.first.first, 'No turns taken yet.'
    first = sweep(101, 12)

    assert_includes first.updates.first[:content], '<@101> took the last turn.'
    assert_equal 19, buttons(first.updates.first[:components]).count { |button| button[:disabled] }
    assert_equal({ 101 => 1 }, game.safe_turns)
    [12, 99].each do |bad_cell|
      rejected = sweep(102, bad_cell)
      assert_equal [{ content: 'That square can no longer be revealed.', ephemeral: true }], rejected.responses
      assert_empty rejected.updates
      assert_equal 101, game.last_player_id
      assert_equal({ 101 => 1 }, game.safe_turns)
    end
    assert_empty @posts

    winner = sweep(102, 4)
    assert_includes winner.updates.first[:content], 'All safe squares cleared!'
    assert_includes winner.updates.first[:content], '<@102> took the last turn.'
    assert buttons(winner.updates.first[:components]).all? { |button| button[:disabled] }
    expire(game, timer)
    assert_match(/has ended/, sweep(103, 12).responses.first[:content])
    assert_empty @message.edits
    result = result_reply
    assert_includes result, '📌 🧹 **Pinsweeper**'
    assert_includes result, '<@102> won the board'
    assert_includes result, "<@101> · 1 turn\n<@102> · 1 turn"
  end

  def test_pinsweeper_loss_preserves_successful_turn_counts
    game, timer = start_pinsweeper
    sweep(101, 5)
    sweep(101, 6)
    loss = sweep(102, 0)
    expire(game, timer)

    assert_includes loss.updates.first[:content], 'A pin was uncovered.'
    assert_includes loss.updates.first[:content], '<@102> took the last turn.'
    assert_equal 5, buttons(loss.updates.first[:components]).count { |button| button[:label] == '📌' }
    result = result_reply
    assert_includes result, '<@102> lost the board'
    assert_includes result, "<@101> · 2 turns\n<@102> · 0 turns"
  end

  def test_pinsweeper_expiry_keeps_progress_disables_the_board_and_posts_once
    game, timer = start_pinsweeper
    sweep(101, 5)
    Process.stub(:clock_gettime, game.expires_at) do
      assert_match(/has ended/, sweep(102, 6).responses.first[:content])
      assert_empty @posts
      2.times { timer.call }
    end

    assert_equal 1, @message.edits.size
    content, _, components = @message.edits.first
    assert_includes content, 'Time ran out.'
    assert_includes content, '<@101> took the last turn.'
    assert buttons(components).all? { |button| button[:disabled] }
    assert_equal '2', buttons(components)[5][:label]
    assert_includes result_reply, '<@101> · 1 turn'
  end

  def test_pinsweeper_expiry_without_turns_posts_even_without_a_click
    game, timer = start_pinsweeper
    expire(game, timer)

    assert_includes @message.edits.first.first, 'No turns taken yet.'
    assert_includes result_reply, 'No successful turns.'
  end

  def test_pinsweeper_expiry_waits_for_a_move_in_progress
    game, timer = start_pinsweeper
    updating = Queue.new
    resume = Queue.new
    interaction = button_event('pinsweeper:5', 101)
    interaction.define_singleton_method(:update_message) do |**update|
      updating << true
      resume.pop
      super(**update)
    end
    mover = Thread.new { handle_pinsweeper_button(interaction) }
    updating.pop
    assert_match(/move is in progress/, sweep(102, 6).responses.first[:content])

    Process.stub(:clock_gettime, game.expires_at) do
      expiring = Thread.new { timer.call }
      resume << true
      mover.value
      expiring.value
    end

    assert_equal 1, @message.edits.size
    assert_includes @message.edits.first.first, '<@101> took the last turn.'
    assert_includes result_reply, '<@101> · 1 turn'
  ensure
    mover&.kill
  end

  private

  def buttons(components)
    components.to_a.flat_map { |row| row.fetch(:components) }
  end

  def monotonic_now
    Process.clock_gettime(Process::CLOCK_MONOTONIC)
  end

  def run_detective_command(channel)
    server = Struct.new(:text_channels).new([channel])
    channel.server = server
    command = Command.new(channel, @message, [])
    command.define_singleton_method(:server) { server }
    Thread.stub(:new, -> {}) { handle_pin_detective_command(command) }
    command
  end

  def start_detective(now: monotonic_now)
    round = PinDetective.new(year: 2018, available_years: [2016, 2018, 2020, 2022],
                             link: PIN_LINK, duration: 300, guess_limit: 3)
    round.start(@message, clue: :clue, now: now)
    $pin_detective_rounds[CHANNEL_ID] = round
  end

  def start_pinsweeper
    command = Command.new(Struct.new(:id).new(CHANNEL_ID), @message, [])
    timer = nil
    Thread.stub(:new, ->(&block) { timer = block }) { handle_pinsweeper_command(command) }
    game = $pinsweeper_games.fetch(@message.id)
    game.board.instance_variable_set(:@pins, [0, 1, 2, 3, 24])
    [game, timer, command]
  end

  def expire(game, timer)
    Process.stub(:clock_gettime, game.expires_at) { timer.call }
  end

  def detective_guess(user_id, year)
    interaction = button_event("pin-detective:#{year}", user_id)
    handle_pin_detective_guess(interaction)
    interaction
  end

  def sweep(user_id, cell)
    interaction = button_event("pinsweeper:#{cell}", user_id)
    handle_pinsweeper_button(interaction)
    interaction
  end

  def button_event(custom_id, user_id)
    Interaction.new(@message, CHANNEL_ID, Struct.new(:id).new(user_id), custom_id, [], [])
  end

  def result_reply
    assert_equal 1, @posts.size
    assert_equal CHANNEL_ID, @posts.first.first
    assert_equal @message, @posts.first.last
    @posts.first[1]
  end
end
