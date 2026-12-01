# frozen_string_literal: true

class PinDetective
  BUTTON_ID = /\Apin-detective:(\d{4})\z/
  TITLE = '📌 🕵️ **Pin Detective**'
  CHOICE_COUNT = 4

  attr_reader :message, :clue, :deadline, :mutex

  def initialize(year:, available_years:, link:, duration:, guess_limit:, current_year: Date.today.year)
    @year = year
    @link = link
    @duration = duration
    @guess_limit = guess_limit
    first_year = [year - 3, current_year - 6].min
    nearby_range = first_year..[year + 3, current_year].min
    nearby_years, other_years = (available_years - [year]).partition { |candidate| nearby_range.cover?(candidate) }
    distractors = nearby_years.sample(CHOICE_COUNT - 1)
    @choices = ([year] + distractors + other_years.sample(CHOICE_COUNT - 1 - distractors.size)).shuffle
    @guesses = {}
    @mutex = Mutex.new
  end

  def start(message, clue:, now: monotonic_time)
    @message = message
    @clue = clue
    @deadline = now + @duration
  end

  def guess(message_id:, user_id:, year:, now: monotonic_time)
    return :closed unless @message&.id == message_id && @deadline && now < @deadline
    return :closed if @guesses.size >= @guess_limit
    return :invalid unless @choices.include?(year)
    return :duplicate if @guesses.key?(user_id)

    @guesses[user_id] = year
    @guesses.size == @guess_limit ? :complete : :accepted
  end

  def components
    view = Discordrb::Webhooks::View.new
    view.row do |row|
      @choices.each do |choice|
        row.button(style: :secondary, label: choice.to_s, custom_id: "pin-detective:#{choice}")
      end
    end
    view
  end

  def content
    players = @guesses.keys.map { |id| "<@#{id}>" }
    participation = case players.size
                    when 0 then 'No guesses yet.'
                    when 1 then "#{players.first} has guessed."
                    else "#{players[0...-1].join(', ')} and #{players.last} have guessed."
                    end
    "#{TITLE} · What year is this pin from? The round ends after #{@guess_limit} guesses " \
      "or #{@duration / 60} minutes.\n#{participation}"
  end

  def summary
    correct = @guesses.values.count(@year)
    participation = @guesses.empty? ? 'No guesses were submitted.' : "#{correct} of #{@guesses.size} guessed correctly."
    "#{TITLE} · The answer was **#{@year}**. #{participation}\n[View the original pin](#{@link})"
  end

  def result
    return summary if @guesses.empty?

    guesses = @guesses.map do |id, year|
      "<@#{id}> guessed #{year} — #{year == @year ? 'correct' : 'incorrect'}."
    end
    [summary, '', *guesses].join("\n")
  end

  private

  def monotonic_time
    Process.clock_gettime(Process::CLOCK_MONOTONIC)
  end
end
